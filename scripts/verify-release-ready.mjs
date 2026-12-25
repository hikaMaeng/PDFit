// Stops a deployment whose source changed after the last committed acceptance report.
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = ['packages/pdfit/src', 'packages/pdfit-bot2/src', 'packages/pdfit-librarian/src', 'apps/pdfit/src'];
const reports = 'apps/pdfit/tests/reports';

/** The reason not to deploy `head` over `deployed`, or null. */
export function releaseProblem(repository, deployed, head = 'HEAD') {
  if (!/^[0-9a-f]{40}$/.test(deployed)) return 'The deployed revision is unknown.';
  const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();
  const range = deployed + '..' + head;
  const code = git('log', '-1', '--format=%H', range, '--', ...source);
  if (!code) return null;
  const report = git('log', '-1', '--format=%H', '--diff-filter=AM', range, '--', reports);
  const covered = report && spawnSync('git', ['-C', repository, 'merge-base', '--is-ancestor', code, report]).status === 0;
  return covered ? null
    : `Source changed in ${code.slice(0, 12)} and no acceptance report under ${reports} was committed with it or after it.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const problem = releaseProblem(repository, process.argv[2] ?? '');
  if (problem) { console.error('[release] ' + problem); process.exitCode = 1; }
  else console.log('[release] Acceptance report covers the source changes.');
}
