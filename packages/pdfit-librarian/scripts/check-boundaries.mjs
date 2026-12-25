import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../src', import.meta.url));
const errors = [];
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
  const file = path.join(entry.parentPath, entry.name);
  const layer = path.relative(root, file).split(path.sep)[0];
  const input = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const target = specifier.text;
      if (target.startsWith('.')) {
        const relative = path.relative(root, path.resolve(path.dirname(file), target));
        const destinationLayer = relative.split(path.sep)[0];
        if (relative.startsWith('..') || (layer === 'common' && destinationLayer !== 'common') ||
            (layer === 'server' && destinationLayer === 'front') || (layer === 'front' && destinationLayer === 'server')) {
          errors.push(`${file}: ${target}`);
        }
      } else if (target.startsWith('@pdfit/')) errors.push(`${file}: ${target}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(input);
}
if (errors.length) throw new Error(`Librarian import boundary violations:\n${errors.join('\n')}`);
console.log('Librarian import boundaries passed');
