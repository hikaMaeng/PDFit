import ts from 'typescript';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const rows = [];
let files = 0;
const totals = {};
function inspect(file) {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const server = file.includes('/server/');
  files++;
  function visit(n, owner = [], loop = false, parallel = false) {
    if (ts.isFunctionLike(n) && n.body) {
      const name = n.name ?? n.parent?.name;
      if (name) owner = [...owner, name.getText(src)];
      if (!ts.isCallExpression(n.parent)) loop = parallel = false;
    }
    if (ts.isIterationStatement(n, false)) loop = true;
    if (ts.isCallExpression(n)) {
      const expr = n.expression.getText(src);
      const method = expr.split('.').at(-1);
      const iteration = ['map','forEach','reduce','flatMap'].includes(method);
      if (['Promise.all','Promise.allSettled'].includes(expr)) parallel = true;
      let arg = n.arguments[0];
      while (arg && ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken) arg = arg.left;
      const first = !arg ? '' : ts.isStringLiteralLike(arg) ? arg.text :
        ts.isTemplateExpression(arg) ? arg.head.text : arg.getText(src);
      let kind, operation, detail = '';
      if (server && method === 'query') {
        kind = 'PG';
        operation = /^\s*(SELECT|WITH|INSERT|DELETE|UPDATE|BEGIN|COMMIT|ROLLBACK|ALTER|CREATE|DROP|DO|SET|SAVEPOINT|RELEASE|LISTEN|TRUNCATE|UNLISTEN|SHOW|RESET|GRANT|REVOKE|LOCK|VALUES|COPY|END|DISCARD|COMMENT|ANALYZE|VACUUM)\b/i.exec(first)?.[1].toUpperCase() ?? 'dynamic';
        detail = [...new Set([...first.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-z_][\w.]*)/gi)].map(m => m[1]))].join(',');
      } else if (server && /(?:^|\.)(?:router|app|api)\.(get|post|use|route|all|put|patch|delete)$/i.test(expr)) {
        kind = 'route'; operation = method.toUpperCase(); detail = first;
      } else if (!server && ['fetch','request','apiFetch','fetchJson','requestJson'].includes(method)) {
        kind = 'client'; operation = method; detail = first;
      }
      if (kind) {
        const line = src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
        const key = kind + '/' + operation;
        totals[key] = (totals[key] ?? 0) + 1;
        rows.push([kind, operation, file, line, owner.join('.'), loop ? 'loop' : '', parallel ? 'group' : '', detail.slice(0, 100)]);
      }
      ts.forEachChild(n, child => visit(child, owner, loop || (iteration && child === n.arguments[0]), parallel));
      return;
    }
    ts.forEachChild(n, child => visit(child, owner, loop, parallel));
  }
  visit(src);
}
function scan(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : 1)) {
    const file = join(dir, item.name).replaceAll('\\', '/');
    if (item.isDirectory()) scan(file);
    else if (/\.[cm]?[jt]sx?$/.test(file)) inspect(file);
  }
}
for (const parent of ['apps','packages']) {
  for (const pkg of readdirSync(parent, {withFileTypes:true})) {
    if (!pkg.isDirectory()) continue;
    const path = join(parent, pkg.name);
    if (readdirSync(path).includes('src')) scan(join(path,'src'));
  }
}
console.log({ files, totals });
const header = ['kind','operation','source','line','scope','repeat','parallel','table_or_path_prefix'];
const report = [header, ...rows].map(row => row.map(v => String(v).replace(/[\t\r\n]+/g,' ')).join('\t')).join('\n') + '\n';
if (process.argv[2]) writeFileSync(process.argv[2], report, { encoding: 'utf8', flag: 'wx' });
