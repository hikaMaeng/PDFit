import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Hash the installed runtime independently on each side of a static update.
// Ignore only the two display versions and known browser-only directories.
export function signatures(app) {
  const runtime = createHash('sha256');
  const schema = createHash('sha256');
  function visit(name) {
    const file = path.join(app, name);
    let data = readFileSync(file);
    if (name === 'package.json' || name === 'dist/node_modules/@pdfit/pdfit/package.json') {
      const json = JSON.parse(data);
      delete json.version;
      data = JSON.stringify(json);
    }
    const entry = JSON.stringify([name, createHash('sha256').update(data).digest('hex')]);
    runtime.update(entry);
    if (!name.startsWith('dist/server/routes/')) schema.update(entry);
  }
  function walk(dir) {
    for (const entry of readdirSync(path.join(app, dir), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const name = dir + '/' + entry.name;
      if (/^dist\/node_modules\/@pdfit\/(pdfit|bot2|librarian)\/dist\/(front|client)$/.test(name)) continue;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) visit(name);
      else throw new Error('Unexpected runtime link');
    }
  }
  visit('package.json');
  walk('dist/server');
  walk('dist/node_modules');
  return { runtimeDigest: runtime.digest('hex'), schemaDigest: schema.digest('hex') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const dir of process.argv.slice(2)) console.log(signatures(dir).runtimeDigest);
}
