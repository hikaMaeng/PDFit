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
for (const kind of ['apps', 'packages']) {
  const workspace = join(root, kind);
  if (!existsSync(workspace)) continue;
  for (const module of readdirSync(workspace, { withFileTypes: true })) {
    if (module.isDirectory()) roots.push(join(workspace, module.name, 'src'), join(workspace, module.name, 'scripts'));
  }
}

for (const directory of roots.filter(path => existsSync(path))) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:[cm]?[jt]s|[jt]sx|json)$/i.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    if (relative(file, policy) === '') continue;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false);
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
}
if (!process.exitCode) console.log('verify:llm-requests passed');
