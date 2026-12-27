import { signatures } from './native-signature.mjs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const target = process.argv[2] && path.resolve(process.argv[2]);
if (!target) throw new Error('Usage: npm run build:native -- <new output directory>');
const app = path.join(repository, 'apps', 'pdfit');
const release = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));
const revision = execFileSync('git', ['-C', repository, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['-C', repository, 'status', '--porcelain'], { encoding: 'utf8' }).length > 0;

await mkdir(target);
await cp(path.join(app, 'dist'), path.join(target, 'dist'), { recursive: true, errorOnExist: true, force: false });
await cp(path.join(app, 'docker', 'package.json'), path.join(target, 'package.json'), { errorOnExist: true, force: false });
await cp(path.join(repository, 'scripts/native-signature.mjs'), path.join(target, 'native-signature.mjs'));
await writeFile(path.join(target, 'release.json'), JSON.stringify({ version: release.version, revision, dirty, ...signatures(target) }, null, 2) + '\n', { flag: 'wx' });
console.log(`Staged PDFit native runtime in ${target}`);
