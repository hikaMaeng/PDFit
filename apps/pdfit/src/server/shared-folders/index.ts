// A present file: path is relative and slash-separated, revision is nonempty. A deletion is a null revision.
export type SharedFile = { path: string; revision: string };

export { createSharedFolderJournal } from './journal.js';
export { initializeSharedFileProjection, listSharedFiles, setSharedFileLabel } from './projection.js';
