import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const sourceRoot = path.join(packageRoot, 'src');
const appRoot = path.resolve(packageRoot, '../../apps/pdfit');
const appPrefix = relativePath(appRoot) + '/';
const protocolRoot = 'src/common/protocol/';
const browserLayers = new Set(['client', 'front']);
const canonical = ts.sys.useCaseSensitiveFileNames ? (file) => file : (file) => file.toLowerCase();

function relativePath(file) {
  return path.relative(packageRoot, file).split(path.sep).join('/');
}

function layer(file) {
  if (file?.startsWith(appPrefix)) file = file.slice(appPrefix.length);
  return file?.startsWith('src/') ? file.split('/')[1] : undefined;
}

function resolverFor(configName, root = packageRoot) {
  const configFile = path.join(root, configName);
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));

  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, configFile);
  if (parsed.errors.length) {
    throw new Error(parsed.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
  }

  const cache = ts.createModuleResolutionCache(root, canonical, parsed.options);
  return (specifier, importer, mode) => {
    // Resolve workspace layers even before the first build has emitted declarations.
    if (specifier.startsWith('@pdfit/pdfit/')) return 'src/' + specifier.slice('@pdfit/pdfit/'.length);
    const resolved = ts.resolveModuleName(specifier, importer, parsed.options, ts.sys, cache, undefined, mode).resolvedModule;
    // Package exports can point at declarations in dist. Classify them by their source layer.
    return resolved && canonical(relativePath(resolved.resolvedFileName)).replace(/^dist\//, 'src/');
  };
}

function moduleReference(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) {
      return node.arguments[0];
    }
  }
}

function isLegacyJournalType(importer, target, node) {
  return importer === 'src/shared/index.ts'
    && target === 'src/server/pdf-page-edit/journal.ts'
    && ts.isImportTypeNode(node)
    && !node.isTypeOf
    && node.qualifier?.getText() === 'PageEditJournal'
    && ts.isPropertySignature(node.parent)
    && node.parent.name.getText() === 'pageEditJournal'
    && ts.isInterfaceDeclaration(node.parent.parent)
    && node.parent.parent.name.text === 'MetadataStore';
}

function violatesBoundary(importer, target, node) {
  if (!importer.startsWith(appPrefix) && target?.startsWith(appPrefix)) return true;
  if (importer.startsWith(protocolRoot)) return !target?.startsWith(protocolRoot);
  const from = layer(importer);
  const to = layer(target);
  if (from === 'shared' && (to === 'server' || browserLayers.has(to))) {
    return !isLegacyJournalType(importer, target, node);
  }
  return (from === 'server' && browserLayers.has(to)) || (browserLayers.has(from) && to === 'server');
}

const resolveServer = resolverFor('tsconfig.json');
const resolveFront = resolverFor('tsconfig.front.json');
const appServer = resolverFor('tsconfig.server.json', appRoot);
const appFront = resolverFor('tsconfig.json', appRoot);
const files = [sourceRoot, path.join(appRoot, 'src')].flatMap(root =>
  ts.sys.readDirectory(root, ['.ts', '.tsx', '.mts', '.cts'], undefined, ['**/*'])).sort();
const violations = [];

for (const file of files) {
  const importer = relativePath(file);
  const from = layer(importer);
  if (!browserLayers.has(from) && from !== 'server' && from !== 'shared' && !importer.startsWith(protocolRoot)) {
    continue;
  }

  const resolvers = importer.startsWith(appPrefix) ? [from === 'server' ? appServer : appFront]
    : from === 'server' ? [resolveServer]
    : browserLayers.has(from) ? [resolveFront]
    : [resolveServer, resolveFront];
  const text = ts.sys.readFile(file);
  if (text === undefined) throw new Error('Cannot read ' + file);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  function visit(node) {
    const reference = moduleReference(node);
    // Only string-literal paths are statically resolvable.
    if (reference && ts.isStringLiteralLike(reference)) {
      const commonJs = ts.isImportEqualsDeclaration(node) || (ts.isCallExpression(node)
        ? node.expression.kind !== ts.SyntaxKind.ImportKeyword
        : file.endsWith('.cts'));
      const mode = commonJs ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
      const targets = new Set(resolvers.map((resolve) => resolve(reference.text, file, mode)).filter(Boolean));
      if (!targets.size) targets.add(undefined);
      const forbidden = [...targets].filter((target) => violatesBoundary(importer, target, node));
      if (forbidden.length) {
        const { line, character } = source.getLineAndCharacterOfPosition(reference.getStart(source));
        const destination = forbidden.filter(Boolean).join(', ') || 'outside protocol';
        violations.push(importer + ':' + (line + 1) + ':' + (character + 1)
          + ' forbidden import "' + reference.text + '" (' + destination + ')');
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
}

if (violations.length) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else {
  console.log('PDFit import boundaries passed.');
}
