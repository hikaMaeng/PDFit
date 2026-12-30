import ts from 'typescript';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const popup = 'packages/pdfit/src/front/components/viewer-popup/Popup.tsx';
const frame = 'packages/pdfit/src/front/components/viewer-popup/ViewerPopupFrame.tsx';
const primitives = new Set(['Dialog', 'Modal', 'Popover', 'ModalUnstyled']);
const native = new Set(['confirm', 'prompt', 'alert']);
// Portals used by existing viewer controls, not window surfaces.
const portals = new Set([
  frame, 'packages/pdfit-bot2/src/front/index.tsx',
  ...['ViewerToolbar/index', 'PdfGpuViewer/DocumentTextLayer', 'PdfGpuViewer/index', 'stickers/StickerPicker']
    .map(file => 'packages/pdfit/src/front/components/' + file + '.tsx'),
]);
const literal = node => node && ts.isStringLiteralLike(node) ? node.text : undefined;
const name = node => node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : node?.getText();

export function inspectPopups(file, source) {
  if (file === popup) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const errors = [];
  function report(node, what) {
    const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    errors.push(file + ':' + line + ' ' + what + ' — use PopupDialog, PopupPopover or ViewerPopupFrame');
  }
  function checkModule(node, specifier, bindings) {
    if (!specifier || !/^@mui\/(material|base|joy)(\/|$)/.test(specifier)) return;
    if (specifier.split('/').some(part => primitives.has(part))) report(node, specifier);
    else if (specifier.split('/').length > 2) return;
    else if (!bindings || ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings)) report(node, specifier + ' wildcard');
    else for (const item of bindings.elements) {
      if (!item.isTypeOnly && primitives.has(name(item.propertyName ?? item.name))) report(item, item.getText());
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly)
      checkModule(node, literal(node.moduleSpecifier), node.importClause?.namedBindings);
    if (ts.isExportDeclaration(node) && !node.isTypeOnly)
      checkModule(node, literal(node.moduleSpecifier), node.exportClause);
    if (ts.isCallExpression(node)) {
      const e = node.expression;
      const method = ts.isPropertyAccessExpression(e) ? name(e.name) :
        ts.isElementAccessExpression(e) ? literal(e.argumentExpression) : name(e);
      if (method === 'require' || e.kind === ts.SyntaxKind.ImportKeyword)
        checkModule(node, literal(node.arguments[0]));
      if (method === 'createPortal' && !portals.has(file)) report(node, method);
      if (method === 'showModal' || (method === 'createElement' && literal(node.arguments[0]) === 'dialog'))
        report(node, method);
      if (native.has(method) && (ts.isIdentifier(e) || ['window', 'globalThis', 'self'].includes(e.expression?.getText()))) {
        report(node, method);
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText().split('.').at(-1);
      if (tag === 'Portal' && !portals.has(file)) report(node, tag);
      if (tag === 'dialog' || primitives.has(tag)) report(node, tag);
    }
    if (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) {
      const key = name(node.name);
      const value = node.initializer;
      const text = literal(value && ts.isJsxExpression(value) ? value.expression : value);
      if (key === 'position' && text === 'fixed' && ts.isObjectLiteralExpression(node.parent)) {
        const full = node.parent.properties.some(p => ['inset', 'backdropFilter'].includes(name(p.name)));
        let parent = node.parent;
        while (parent && !ts.isJsxOpeningElement(parent) && !ts.isJsxSelfClosingElement(parent)) parent = parent.parent;
        if (full || parent?.tagName.getText() === 'Paper') report(node, 'custom fixed overlay');
      }
      if (file !== frame && ((key === 'role' && ['dialog', 'alertdialog'].includes(text)) ||
          (key === 'component' && text === 'dialog') || key === 'popover' || key === 'aria-modal')) {
        report(node, key);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return errors;
}

export function verifyPopups() {
  const { workspaces } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const files = workspaces.flatMap(dir => ['front', 'client'].flatMap(layer =>
    ts.sys.readDirectory(path.join(root, dir, 'src', layer), ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs'], undefined, ['**/*'])));
  const errors = files.flatMap(file => inspectPopups(path.relative(root, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')));
  if (!files.length || errors.length) {
    throw new Error(errors.join('\n') || 'No UI source files found');
  } else console.log('Popup boundary passed (' + files.length + ' UI files)');
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) verifyPopups();
