// Applies additive DDL to the owner's account database on the installation that holds the data.
// The development PC has no database administrator password, so the SQL runs there through SSH.
// See docs/15-development-server.md#스키마-변경.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnvFile } from './dev-server.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const usage = 'Usage: npm run dev:schema -- <file.sql | module.js exportName> [--apply]';

/** Statements without comments. A semicolon or comma inside quotes or a comment does not split. */
function statements(sql) {
  const found = [];
  let text = '';
  for (const [token] of sql.matchAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|;|[\s\S]/g)) {
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    if (token === ';') { found.push(text); text = ''; } else text += token;
  }
  return [...found, text].map(statement => statement.trim()).filter(Boolean);
}

/** Splits at commas outside quotes and parentheses. */
function clauses(text) {
  const found = [''];
  let depth = 0;
  for (const [token] of text.matchAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|[\s\S]/g)) {
    if (token === '(') depth += 1;
    if (token === ')') depth -= 1;
    if (token === ',' && !depth) found.push(''); else found[found.length - 1] += token;
  }
  return found.map(clause => clause.trim());
}

const withoutStrings = text => text.replace(/'(?:[^']|'')*'/g, "''");

/** Why the SQL must not run on a database that the deployed server is using. Empty when it only adds. */
export function additiveProblems(sql) {
  const found = statements(sql);
  if (!found.length) return ['There is no statement.'];
  return found.flatMap((statement) => {
    const flat = withoutStrings(statement).replace(/\s+/g, ' ');
    const head = flat.slice(0, 80);
    if (flat.includes('$')) return ['Dollar quoted blocks cannot be checked: ' + head];
    if (/^CREATE TABLE IF NOT EXISTS /i.test(flat)) {
      return /\bAS (SELECT|WITH|TABLE)\b/i.test(flat) ? ['CREATE TABLE AS copies data: ' + head] : [];
    }
    if (/^CREATE (UNIQUE )?INDEX IF NOT EXISTS /i.test(flat)) {
      return /^CREATE UNIQUE/i.test(flat) ? ['A unique index can reject writes of the deployed server: ' + head] : [];
    }
    const alter = /^ALTER TABLE (?:IF EXISTS )?[\w."]+ (.+)$/i.exec(statement.replace(/\s+/g, ' '));
    if (alter) {
      return clauses(alter[1]).flatMap((clause) => {
        const bare = withoutStrings(clause);
        if (!/^ADD COLUMN IF NOT EXISTS /i.test(bare)) return ['Only ADD COLUMN IF NOT EXISTS is allowed: ' + head];
        return /\bNOT NULL\b/i.test(bare) && !/\b(DEFAULT|GENERATED)\b/i.test(bare)
          ? ['A NOT NULL column needs a default for the deployed server: ' + head] : [];
      });
    }
    return ['Not an additive statement: ' + head];
  });
}

/** PowerShell for the installation: one transaction, then the same grants the maintenance step gives. */
export function applyScript(root, sql) {
  if (/['\r\n]/.test(root)) throw new Error('Invalid installation folder.');
  const encoded = Buffer.from(sql, 'utf8').toString('base64');
  return `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$r='${root}'
$psql=Join-Path $r 'pgsql\\bin\\psql.exe'
$env:PGPASSWORD=(Get-Content -LiteralPath (Join-Path $r 'secrets\\postgres.pass') -Raw).Trim()
$env:PGCLIENTENCODING='UTF8'
$c='-h','127.0.0.1','-p','15432','-U','postgres','-v','ON_ERROR_STOP=1'
$db=@(& $psql @c -d pdfit_control -Atc "select d.database_name from pdfit_auth_bootstrap b join pdfit_account_databases d on d.account_id=b.account_id::text where d.state='ready'")
if($db.Count -ne 1 -or $db[0] -notmatch '^pdfit_a_[0-9a-f]{40}$'){throw 'Owner database not found'}
$role=$db[0].Replace('pdfit_a_','pdfit_r_')
$file=Join-Path $env:TEMP ('pdfit-dev-schema-'+[guid]::NewGuid()+'.sql')
$grants="\`nGRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO $role;\`nGRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO $role;\`n"
try{
  [IO.File]::WriteAllText($file,"SET lock_timeout='5s';\`n"+[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))+$grants,(New-Object Text.UTF8Encoding($false)))
  & $psql @c -d $db[0] -q -1 -f $file
  if($LASTEXITCODE -ne 0){throw 'Schema was not applied'}
}finally{Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue; $env:PGPASSWORD=$null}
"Applied to "+$db[0]
`;
}

async function main(args) {
  const apply = args.includes('--apply');
  const [source, name, ...rest] = args.filter(arg => arg !== '--apply');
  if (!source || rest.length) throw new Error(usage);
  const sql = source.endsWith('.sql') ? readFileSync(source, 'utf8')
    : (await import(pathToFileURL(path.resolve(source)).href))[name];
  if (typeof sql !== 'string') throw new Error(usage);
  const problems = additiveProblems(sql);
  if (problems.length) throw new Error('Refusing to apply:\n  - ' + problems.join('\n  - '));
  console.log(statements(sql).map(statement => statement + ';').join('\n'));
  if (!apply) { console.log('[dev:schema] Checked only. Add --apply to run it on the owner database.'); return; }

  const values = parseEnvFile(readFileSync(path.join(repository, '.dev', 'dev.env'), 'utf8'));
  const host = values.PDFIT_DEV_SCHEMA_SSH;
  const root = values.PDFIT_DEV_SCHEMA_ROOT;
  if (!host || !root || host.startsWith('-')) throw new Error('Set PDFIT_DEV_SCHEMA_SSH and PDFIT_DEV_SCHEMA_ROOT in .dev/dev.env.');
  // A file is copied and run: a script piped to PowerShell never saw the end of its input once it grew.
  const remote = 'pdfit-dev-schema-' + randomUUID() + '.ps1';
  const directory = mkdtempSync(path.join(tmpdir(), 'pdfit-schema-'));
  const run = (command, argv) => {
    const result = spawnSync(command, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...argv], { encoding: 'utf8', timeout: 120_000 });
    if (result.status === 0) return result.stdout;
    throw new Error('Schema was not applied (' + command + ' exit ' + result.status + (result.error ? ', ' + result.error.message : '') + ').\n' +
      ((result.stderr ?? '') + (result.stdout ?? '')).slice(-2000));
  };
  try {
    writeFileSync(path.join(directory, remote), '\uFEFF' + applyScript(root, sql));
    run('scp', ['-q', path.join(directory, remote), host + ':' + remote]);
    // scp writes into the login folder, which is also where the remote command starts.
    const output = run('ssh', ['-n', host, 'powershell -NoProfile -ExecutionPolicy Bypass -File ' + remote + ' & del ' + remote]);
    process.stdout.write(output);
    if (!output.includes('Applied to pdfit_a_')) throw new Error('Schema was not applied.\n' + output.slice(-2000));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.argv.slice(2)).catch((error) => { console.error('[dev:schema] ' + error.message); process.exitCode = 1; });
}
