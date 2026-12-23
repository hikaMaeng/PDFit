import { execFile } from 'node:child_process';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { defineTask } from '../tasks/taskProtocol.js';
import { createLibraryPathCheck } from './filesystem.js';
import type { LibraryFileOperationResult } from '../../shared/libraryFileOperations.js';

export interface LibraryDiskOperation {
  source: string;
  destination: string | null;
  staging: string;
  size: number;
  modifiedAt: string;
  libraryRoot?: string;
}

const exec = promisify(execFile);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

function stat(file: string): Promise<Stats | null> {
  return fs.lstat(file).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  });
}

function expected(entry: Stats | null, operation: LibraryDiskOperation): boolean {
  return entry?.isFile() === true && entry.size === operation.size && entry.mtime.getTime() === Date.parse(operation.modifiedAt);
}

function changed(entry: Stats): LibraryFileOperationResult {
  if (!entry.isFile()) throw new Error('The original path no longer contains a regular file.');
  return { status: 'source-changed', size: entry.size, modifiedAt: entry.mtime.toISOString() };
}

/** Publish without replacing a file written by an external SMB client. */
async function moveExclusive(source: string, destination: string): Promise<boolean> {
  if (process.platform === 'linux') {
    await exec('mv', ['--no-clobber', '--no-target-directory', '--', source, destination]);
    return !(await stat(source));
  }
  if (process.platform === 'win32') {
    // SMB servers can reject hard links. File.Move uses Windows' exclusive
    // rename semantics, while Node's rename replaces an occupied destination.
    const script = `
      try { [IO.File]::Move($env:PDFIT_MOVE_SOURCE, $env:PDFIT_MOVE_DESTINATION) }
      catch [IO.IOException] {
        $code = $_.Exception.GetBaseException().HResult -band 0xffff
        if ($code -eq 80 -or $code -eq 183) { exit 17 }
        throw
      }
    `;
    try {
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        env: { ...process.env, PDFIT_MOVE_SOURCE: source, PDFIT_MOVE_DESTINATION: destination }, windowsHide: true,
      });
      return true;
    } catch (error) {
      if ((error as { code?: number }).code === 17) return false;
      throw error;
    }
  }
  try { await fs.link(source, destination); }
  catch (error) { if (codeOf(error) === 'EEXIST') return false; throw error; }
  await fs.unlink(source);
  return true;
}

const sameFile = (left: Stats, right: Stats) => left.ino !== 0 && left.ino === right.ino && left.dev === right.dev;

export default defineTask<LibraryDiskOperation, LibraryFileOperationResult>({
  async run(operation) {
    const { source, destination, staging } = operation;
    const check = operation.libraryRoot ? createLibraryPathCheck(operation.libraryRoot) : undefined;
    const lookup = async (file: string) => {
      await check?.(file, true);
      return stat(file);
    };
    const move = async (from: string, to: string) => {
      await check?.(from);
      await check?.(to, true);
      return moveExclusive(from, to);
    };
    const remove = async (file: string) => {
      await check?.(file);
      await fs.unlink(file);
    };
    let held = await lookup(staging);
    if (!held) {
      let original = await lookup(source);
      let target = destination && await lookup(destination);
      if (destination && path.dirname(source) === path.dirname(destination) && source.toLowerCase() === destination.toLowerCase()) {
        await check?.(path.dirname(source));
        const names = await fs.readdir(path.dirname(source));
        if (!names.includes(path.basename(source))) original = null;
        if (!names.includes(path.basename(destination))) target = null;
      }
      if (!original) {
        if (!destination || expected(target || null, operation)) return { status: 'applied' };
        throw new Error('The PDF is missing at both the original and destination paths.');
      }
      if (!expected(original, operation)) return changed(original);
      if (target || (destination && !(await lookup(path.dirname(destination)))?.isDirectory())) return { status: 'restore' };
      if (!await move(source, staging)) throw new Error('The staging path is already in use.');
      held = await lookup(staging);
    }

    if (!held) throw new Error('The staged PDF is missing.');
    if (!expected(held, operation)) {
      if (!held.isFile() || !await move(staging, source)) throw new Error('The staged file does not match the indexed PDF.');
      return changed(held);
    }
    // On platforms using a link followed by unlink, a process exit may leave both names.
    const original = await lookup(source);
    if (original && sameFile(original, held)) await remove(source);
    if (!destination) {
      await remove(staging);
      return { status: 'applied' };
    }

    const target = await lookup(destination);
    if (target && sameFile(target, held)) {
      await remove(staging);
      return { status: 'applied' };
    }
    if (!target && (await lookup(path.dirname(destination)))?.isDirectory() && await move(staging, destination)) return { status: 'applied' };
    if (await move(staging, source)) return { status: 'restore' };
    throw new Error('Both the original and destination paths are occupied; the PDF remains staged.');
  },
});
