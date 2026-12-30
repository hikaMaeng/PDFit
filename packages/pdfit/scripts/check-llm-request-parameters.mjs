import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../../../', import.meta.url));
const policy = fileURLToPath(new URL('../src/server/services/llm-output-token-parameters.json', import.meta.url));
const { names, exactNames } = JSON.parse(readFileSync(policy, 'utf8'));
const outputTokenKeys = new Set(names.map(key => key.replaceAll('_', '')));
const exactOutputTokenKeys = new Set(exactNames);
const roots = [join(root, 'bin'), join(root, 'scripts')];
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
for (const workspace of manifest.workspaces) {
  roots.push(join(root, workspace, 'src'), join(root, workspace, 'scripts'));
}

// Production network calls must go through sendInference. Review non-model HTTP clients
// individually, including new calls in existing files. Type resolution catches renamed fetch.
const reviewedCalls = new Map(Object.entries({
  'apps/pdfit/src/server/services/aiModelFetch.ts': 1,
  'apps/pdfit/src/server/services/comicAiRequest.ts': 1,
  'apps/pdfit/src/server/services/mcpClient.ts': 2,
  'apps/pdfit/src/server/runtime/maintenanceClient.ts': 1,
  'apps/pdfit/src/server/runtime/workspace.ts': 3,
  'packages/pdfit/src/server/api/annotations/files.ts': 1,
  'packages/pdfit/src/server/bookstore-links/lookup.worker.ts': 1,
  'packages/pdfit/src/server/covers/coverSources.ts': 3,
  'packages/pdfit/src/server/free-drive/deletion.ts': 1,
  'packages/pdfit/src/server/free-drive/drive.ts': 1,
  'packages/pdfit/src/server/free-drive/router.ts': 1,
  'packages/pdfit/src/server/ocr/pdfPageTextTask.worker.ts': 1,
  'packages/pdfit/src/server/services/publicWebSearch.ts': 1,
  'packages/pdfit/src/server/services/tagSuggestion.ts': 4,
  'packages/pdfit/src/server/study-comic/comicAiClient.ts': 1,
  'packages/pdfit/src/server/study-comic/educationLibraryRouter.ts': 1,
  'packages/pdfit/src/server/services/inferencePolicy.ts': 2,
}));
const endpoints = /\/(?:chat\/completions|completions|responses|embeddings|audio\/(?:speech|transcriptions)|images\/(?:generations|edits)|api\/(?:chat|generate|embed))(?:[/?#]|$)/i;
const allowedUrls = new Set([
  'packages/pdfit/src/server/services/aiModelRequest.ts',
  'packages/pdfit/src/server/embedding/client.ts',
  'packages/pdfit/src/server/page-speech/synthesis.ts',
  'packages/pdfit/src/server/study-comic/generate.ts',
  'apps/pdfit/src/server/services/bot2Media.ts',
  'apps/pdfit/src/server/services/comicAiImage.ts',
  'apps/pdfit/src/server/runtime/comicAiRelay.ts',
  'apps/pdfit/src/server/services/comicAiText.ts',
]);
const modelSdk = /^(?:openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai|ollama|@ai-sdk\/[^/]+|ai)(?:\/|$)/;

function inspectOutbound(source, file, checker) {
  const server = file.includes('/src/server/') || file.endsWith('/tests/model-eval.mjs');
  let remaining = reviewedCalls.get(file) ?? 0;
  function reject(node) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    console.error(`${file}:${line + 1}:${character + 1} Inference must use sendInference. Review outbound call: ${node.getText(source).slice(0, 65)}`);
    process.exitCode = 1;
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const module = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      const network = /^(?:node:)?https?$|^(?:axios|undici|node-fetch|got)(?:\/|$)/.test(module);
      const serverOnly = bindings && ts.isNamedImports(bindings) && bindings.elements.every(item =>
        item.isTypeOnly || (item.propertyName ?? item.name).text === 'createServer');
      if (network && !node.importClause?.isTypeOnly && !serverOnly &&
          !['apps/pdfit/src/server/services/aiModelFetch.ts', 'apps/pdfit/src/server/runtime/maintenanceClient.ts'].includes(file) && server) {
        reject(node.moduleSpecifier);
      }
    }
    if (ts.isStringLiteralLike(node)) {
      if (!allowedUrls.has(file) && endpoints.test(node.text)) reject(node);
      if (modelSdk.test(node.text) && (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent) ||
        (ts.isCallExpression(node.parent) && ['import', 'require'].includes(node.parent.expression.getText(source))))) reject(node);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (/\b(?:chat\.completions|responses|embeddings|audio\.speech)\.create$|\bimages\.(?:generate|edit)$/.test(callee)) reject(node);
      const args = node.arguments;
      if (server && !file.endsWith('/tests/model-eval.mjs')) {
        if (callee === 'sendInference' && /^(?:globalThis\.)?fetch$|^fetchAiModel$/.test(args[0]?.getText(source))) reject(node);
        if (/^streamAi(?:Chat)?Completion$/.test(callee)) {
          const options = args[2];
          if (!options || !ts.isObjectLiteralExpression(options) ||
              !['context', 'request'].every(key => options.properties.some(p => p.name?.getText(source) === key))) reject(node);
        }
      }
      if (server) {
        const signature = checker.getResolvedSignature(node);
        const declaration = signature?.declaration;
        const nativeFetch = declaration?.name?.getText() === 'fetch' && declaration.getSourceFile().isDeclarationFile;
        const raw = /^(?:(?:globalThis|window|this|options|client|http|https|axios|undici)\.)?(?:fetch|fetchAiModel|modelFetch|modelRequest|requestComic|undiciFetch|transport|axios)$/.test(callee);
        const request = /(?:^|\.)(request|post)$/.test(callee) && args.length >= 2 &&
          !/(?:^|\.)(?:router|app|api|server)\.post$/.test(callee) &&
          !['packages/pdfit/src/server/pdf-chunks/service.ts','packages/pdfit/src/server/free-drive/drive.ts'].includes(file);
        if ((nativeFetch || raw || request) && --remaining < 0) reject(node.expression);
      }
      if (callee === 'JSON.stringify' && args.length && ts.isObjectLiteralExpression(args[0])) {
        const keys = args[0].properties.map(p => p.name?.getText(source).replace(/['"]/g, ''));
        if (keys.includes('model') && keys.some(k => ['messages', 'prompt', 'input'].includes(k))) reject(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

const sources = [];
for (const directory of roots.filter(path => existsSync(path))) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:[cm]?[jt]s|[jt]sx|json)$/i.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    if (relative(file, policy) === '') continue;
    sources.push(file);
  }
}
for (const workspace of manifest.workspaces) {
  const evaluation = join(root, workspace, 'tests/model-eval.mjs');
  if (existsSync(evaluation)) sources.push(evaluation);
}
const servers = sources.filter(file => /[\\/]src[\\/]server[\\/]|model-eval\.mjs$/.test(file));
const program = ts.createProgram(servers, { target: ts.ScriptTarget.ESNext, noResolve: true, types: [], allowJs: true });
const checker = program.getTypeChecker();
for (const file of sources) {
  const source = program.getSourceFile(file) ?? ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  inspectOutbound(source, relative(root, file).replaceAll('\\', '/'), checker);
  function visit(node) {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      const key = node.text;
      if (exactOutputTokenKeys.has(key) || outputTokenKeys.has(key.replaceAll('_', '').toLowerCase())) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        console.error(`${relative(root, file)}:${line + 1}:${character + 1} LLM requests may not set ${key}.`);
        process.exitCode = 1;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
if (!process.exitCode) console.log('verify:llm-requests passed');
