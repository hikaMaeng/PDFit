import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

interface AccountBooks {
  directory: string;
  legacyBooks: string;
}

interface TreeEntry {
  relative: string;
  kind: 'directory' | 'file';
  bytes: number;
  modifiedMs: number;
  digest?: string;
}

interface PlannedTree {
  name: string;
  entries: TreeEntry[];
}

interface BookRootPlan {
  version: 1;
  root: string;
  owner: string | null;
  accounts: Array<AccountBooks & { trees: PlannedTree[] }>;
  ownerTrees: PlannedTree[];
  completed: boolean;
}

const ACCOUNT_DIRECTORY = /^pdfit_a_[a-f0-9]{40}$/;
const STATE_FILE = 'book-root-files-v1.json';
const INTERNAL_DATA = '.pdfit-data';
const fold = (name: string) => name.normalize('NFC').toLowerCase();

function safeName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);
}

function under(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function getStat(target: string) {
  return lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function checkedDirectory(directory: string): Promise<string> {
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe book-root directory: ' + directory);
  const actual = await realpath(directory);
  if (path.relative(actual, directory)) throw new Error('Book-root directory resolves outside its configured path: ' + directory);
  return actual;
}

async function namesIn(directory: string): Promise<string[]> {
  const names = (await readdir(directory)).sort();
  const unique = new Set<string>();
  for (const name of names) {
    if (!safeName(name) || unique.has(fold(name))) throw new Error('Unsafe or colliding book-root names in ' + directory);
    unique.add(fold(name));
  }
  return names;
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function inspectTree(target: string, hashFiles: boolean, options: {
  expectedDevice?: number;
  settleCopiedTimes?: boolean;
} = {}): Promise<TreeEntry[]> {
  const entries: TreeEntry[] = [];
  const device = options.expectedDevice ?? (await lstat(target)).dev;
  async function visit(file: string, relative: string, settleCopiedTimes = options.settleCopiedTimes): Promise<void> {
    const start = entries.length;
    const stat = await lstat(file);
    if (stat.dev !== device || stat.isSymbolicLink() || path.relative(await realpath(file), file)) {
      throw new Error('Book-root tree contains a link or mounted subtree: ' + file);
    }
    if (stat.isDirectory()) {
      entries.push({ relative, kind: 'directory', bytes: 0, modifiedMs: stat.mtimeMs });
      for (const name of await namesIn(file)) {
        await visit(path.join(file, name), relative ? relative + '/' + name : name);
      }
    } else if (stat.isFile()) {
      const digest = hashFiles ? await sha256(file) : undefined;
      entries.push({ relative, kind: 'file', bytes: stat.size, modifiedMs: stat.mtimeMs, ...(digest && { digest }) });
    } else {
      throw new Error('Book-root tree contains a special file: ' + file);
    }
    const current = await lstat(file);
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) {
      throw new Error('Book-root file changed during verification: ' + file);
    }
    if (current.mtimeMs === stat.mtimeMs && current.ctimeMs === stat.ctimeMs) return;
    // CIFS may first return cached utimes values and reveal the server's second-precision values on read.
    if (settleCopiedTimes && current.mtimeMs % 1000 === 0 && current.ctimeMs === current.mtimeMs &&
        Math.abs(current.mtimeMs - stat.mtimeMs) < 1000) {
      entries.length = start;
      await visit(file, relative, false);
      return;
    }
    throw new Error('Book-root timestamps changed during verification: ' + file);
  }
  await visit(target, '');
  return entries;
}

function checkTree(actual: TreeEntry[], expected: TreeEntry[], timestampsTolerance: number, target: string): void {
  if (actual.length !== expected.length || actual.some((entry, index) => {
    const match = expected[index];
    const timeDifference = Math.abs(entry.modifiedMs - match.modifiedMs);
    // Some Docker host binds only retain whole seconds when setting the destination time.
    const roundedCopyTime = timestampsTolerance > 0 && entry.modifiedMs % 1000 === 0 && timeDifference < 1000;
    return entry.relative !== match.relative || entry.kind !== match.kind || entry.bytes !== match.bytes ||
      entry.digest !== match.digest || (timeDifference > timestampsTolerance && !roundedCopyTime);
  })) {
    throw new Error('Book-root tree differs from its verified migration plan: ' + target);
  }
}

function treePath(root: string, relative: string): string {
  if (!relative) return root;
  const parts = relative.split('/');
  if (!parts.every(safeName)) throw new Error('Invalid path in book-root migration plan');
  return path.join(root, ...parts);
}

async function ensureDirectory(directory: string): Promise<void> {
  try {
    await mkdir(directory, { mode: 0o770 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  await checkedDirectory(directory);
}

async function copyEntries(source: string, destination: string, entries: TreeEntry[], scratch: string): Promise<void> {
  for (const entry of entries) {
    const target = treePath(destination, entry.relative);
    if (entry.kind === 'directory') {
      await ensureDirectory(target);
      continue;
    }
    if (await getStat(target)) {
      checkTree(await inspectTree(target, true, { settleCopiedTimes: true }), [{ ...entry, relative: '' }], 2, target);
      continue;
    }
    const staged = await getStat(scratch);
    if (staged) {
      if (!staged.isFile() || staged.isSymbolicLink()) throw new Error('Unsafe book-root copy staging file: ' + scratch);
      await unlink(scratch);
    }
    const original = treePath(source, entry.relative);
    await checkedDirectory(path.dirname(original));
    await checkedDirectory(path.dirname(scratch));
    await pipeline(createReadStream(original), createWriteStream(scratch, { flags: 'wx', mode: 0o660, flush: true }));
    await utimes(scratch, entry.modifiedMs / 1000, entry.modifiedMs / 1000);
    checkTree(await inspectTree(scratch, true, { settleCopiedTimes: true }), [{ ...entry, relative: '' }], 2, scratch);
    await checkedDirectory(path.dirname(target));
    if (await getStat(target)) throw new Error('Book-root copy destination appeared during migration: ' + target);
    await rename(scratch, target);
  }
  for (const entry of [...entries].reverse()) {
    if (entry.kind === 'directory') await utimes(treePath(destination, entry.relative), entry.modifiedMs / 1000, entry.modifiedMs / 1000);
  }
  checkTree(await inspectTree(destination, true, { settleCopiedTimes: true }), entries, 2, destination);
}

export async function copyVerifiedBookRootTree(source: string, destination: string): Promise<void> {
  source = await checkedDirectory(path.resolve(source));
  destination = path.resolve(destination);
  if (under(source, destination) || under(destination, source)) throw new Error('Book-root copy locations overlap');
  await checkedDirectory(path.dirname(destination));
  const entries = await inspectTree(source, true);
  const scratch = path.join(path.dirname(destination), '.' + path.basename(destination) + '.pdfit-copy-part');
  await copyEntries(source, destination, entries, scratch);
  checkTree(await inspectTree(source, true), entries, 0, source);
}

async function savePlan(file: string, plan: BookRootPlan): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(plan) + '\n', 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  if (process.platform !== 'win32') {
    const directory = await open(path.dirname(file), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}

export async function migrateBookRootFiles(options: {
  booksRoot: string;
  stateDirectory: string;
  accounts: AccountBooks[];
  legacyOwnerDirectory?: string;
}): Promise<void> {
  const root = await checkedDirectory(path.resolve(options.booksRoot));
  const rootDevice = (await lstat(root)).dev;
  const stateDirectory = await checkedDirectory(path.resolve(options.stateDirectory));
  if (under(root, stateDirectory)) throw new Error('Book-root migration plan must be kept outside the book volume root');
  const accounts = options.accounts.map((account) => ({
    directory: account.directory,
    legacyBooks: path.resolve(account.legacyBooks),
  })).sort((left, right) => left.directory.localeCompare(right.directory));
  const identifiers = new Set(accounts.map((account) => account.directory));
  if (identifiers.size !== accounts.length || accounts.some(({ directory, legacyBooks }) =>
    !ACCOUNT_DIRECTORY.test(directory) || under(root, legacyBooks) || under(legacyBooks, root))) {
    throw new Error('Invalid or overlapping account directories in book-root migration');
  }
  const owner = options.legacyOwnerDirectory ?? null;
  if (owner && !identifiers.has(owner)) throw new Error('The legacy book-root owner must be an existing account');

  const stateFile = path.join(stateDirectory, STATE_FILE);
  const stateStat = await getStat(stateFile);
  if (stateStat?.isSymbolicLink() || (stateStat && !stateStat.isFile())) throw new Error('Unsafe book-root migration plan');
  let plan: BookRootPlan;
  if (stateStat) {
    plan = JSON.parse(await readFile(stateFile, 'utf8')) as BookRootPlan;
    if (plan.version !== 1 || plan.root !== root || plan.owner !== owner ||
        JSON.stringify(plan.accounts.map(({ directory, legacyBooks }) => ({ directory, legacyBooks }))) !== JSON.stringify(accounts)) {
      throw new Error('The saved book-root migration belongs to another account layout');
    }
    if (plan.completed) return;
  } else {
    const unclaimed: string[] = [];
    for (const name of await namesIn(root)) {
      const location = path.join(root, name);
      if (name === INTERNAL_DATA) {
        await checkedDirectory(location);
      } else if (identifiers.has(name)) {
        await checkedDirectory(location);
        if ((await namesIn(location)).length) throw new Error('Unowned account directory already exists: ' + location);
      } else if (ACCOUNT_DIRECTORY.test(fold(name)) || fold(name) === INTERNAL_DATA || fold(name).startsWith('.pdfit-book-root-copy-')) {
        throw new Error('Unowned reserved book-root name: ' + location);
      } else {
        unclaimed.push(name);
      }
    }
    const ownerTrees: PlannedTree[] = [];
    if (owner) {
      for (const name of unclaimed) {
        ownerTrees.push({ name, entries: await inspectTree(path.join(root, name), false, { expectedDevice: rootDevice }) });
      }
    }
    const plannedAccounts: BookRootPlan['accounts'] = [];
    for (const account of accounts) {
      const trees: PlannedTree[] = [];
      const taken = new Set(account.directory === owner ? ownerTrees.map(({ name }) => fold(name)) : []);
      if (await getStat(account.legacyBooks)) {
        await checkedDirectory(account.legacyBooks);
        for (const name of await namesIn(account.legacyBooks)) {
          if (taken.has(fold(name))) throw new Error('Conflicting shared and private books in ' + account.directory + ': ' + name);
          trees.push({ name, entries: await inspectTree(path.join(account.legacyBooks, name), true) });
        }
      }
      plannedAccounts.push({ ...account, trees });
    }
    plan = { version: 1, root, owner, accounts: plannedAccounts, ownerTrees, completed: false };
    await savePlan(stateFile, plan);
  }

  for (const account of plan.accounts) {
    const destination = path.join(root, account.directory);
    await ensureDirectory(destination);
    if (account.directory === plan.owner) {
      for (const tree of plan.ownerTrees) {
        if (!safeName(tree.name)) throw new Error('Invalid owner path in book-root migration plan');
        const source = path.join(root, tree.name);
        const target = path.join(destination, tree.name);
        const sourceStat = await getStat(source);
        const targetStat = await getStat(target);
        if (Boolean(sourceStat) === Boolean(targetStat)) throw new Error('Ambiguous legacy owner book location: ' + tree.name);
        if (sourceStat) {
          checkTree(await inspectTree(source, false, { expectedDevice: rootDevice }), tree.entries, 0, source);
          if (await getStat(target)) throw new Error('Book-root rename target appeared during migration: ' + target);
          await rename(source, target);
        }
        checkTree(await inspectTree(target, false, { expectedDevice: rootDevice }), tree.entries, 0, target);
      }
    }
    for (const tree of account.trees) {
      if (!safeName(tree.name)) throw new Error('Invalid private path in book-root migration plan');
      const source = path.join(account.legacyBooks, tree.name);
      const target = path.join(destination, tree.name);
      const scratch = path.join(root, '.pdfit-book-root-copy-' + account.directory);
      checkTree(await inspectTree(source, true), tree.entries, 0, source);
      await copyEntries(source, target, tree.entries, scratch);
      checkTree(await inspectTree(source, true), tree.entries, 0, source);
    }
    const expected = [...account.trees, ...(account.directory === plan.owner ? plan.ownerTrees : [])]
      .map(({ name }) => name).sort();
    if (JSON.stringify(await namesIn(destination)) !== JSON.stringify(expected)) {
      throw new Error('Unplanned files appeared in account book root: ' + destination);
    }
  }

  if (plan.owner && (await namesIn(root)).some((name) => name !== INTERNAL_DATA && !identifiers.has(name))) {
    throw new Error('Unplanned entries remain in the legacy book root');
  }
  await savePlan(stateFile, { ...plan, completed: true });
}
