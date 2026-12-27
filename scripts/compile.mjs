import ts from 'typescript';
import { copyFileSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { digest, receipt, root, save, tree, workspaces } from './build-state.mjs';

// Keep the compiler's state and outputs together. Vite and clean scripts can
// replace dist independently, including on a Turbo cache hit.
const dir = process.cwd();
const config = process.argv[2];
const workspace = workspaces.find(name => path.join(root, name) === dir);
if (!workspace || !/^tsconfig(\.front|\.server)?\.json$/.test(config)) throw new Error('Unknown TypeScript target');
const cache = path.join(root, '.turbo/ts', workspace, config);
const info = path.join(cache, 'state.tsbuildinfo');
const outDir = path.join(cache, 'out');
const file = path.join(cache, 'receipt.json');
const previous = receipt(file);
const format = errors => ts.formatDiagnosticsWithColorAndContext(errors, {
  getCanonicalFileName: n => n, getCurrentDirectory: () => dir, getNewLine: () => '\n',
});
const parsed = ts.getParsedCommandLineOfConfigFile(path.join(dir, config), {}, {
  ...ts.sys, onUnRecoverableConfigFileDiagnostic(d) { throw new Error(format([d])); },
});
if (parsed.errors.length) throw new Error(format(parsed.errors));
const destination = parsed.options.outDir;
const key = digest(JSON.stringify([ts.version, parsed.options, parsed.fileNames]));
const state = () => tree(cache, ['out', 'state.tsbuildinfo']);
mkdirSync(cache, { recursive: true });
if (realpathSync(cache) !== cache) throw new Error('Unsafe TypeScript cache path');
const reuse = previous?.key === key && previous.state === state();
save(file, null);
if (!reuse) {
  rmSync(info, { force: true });
  rmSync(outDir, { force: true, recursive: true });
}
const options = { ...parsed.options, incremental: true, tsBuildInfoFile: info, outDir, noEmitOnError: true };
const program = ts.createIncrementalProgram({ rootNames: parsed.fileNames, options });
const result = program.emit();
if (result.emitSkipped || result.diagnostics.length) {
  throw new Error(format([...ts.getPreEmitDiagnostics(program.getProgram()), ...result.diagnostics]));
}
// An import can disappear without changing the tsconfig root file list.
// Copy only outputs still in this program.
const sources = program.getSourceFiles().filter(f => !f.isDeclarationFile).map(f => f.fileName);
const command = { ...parsed, options, fileNames: sources };
const outputs = new Set(sources.flatMap(name => ts.getOutputFileNames(command, name, !ts.sys.useCaseSensitiveFileNames)));
for (const output of outputs) {
  const relative = path.relative(outDir, output);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unexpected compiler output');
  const target = path.join(destination, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(output, target);
}
save(file, { key, state: state() });
console.log('[ts] ' + config + (reuse ? ' incremental' : ' clean') + ', ' + outputs.size + ' outputs');
