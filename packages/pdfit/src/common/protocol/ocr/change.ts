export interface PageOcrChange {
  folder: string;
  filename: string;
  pageIndex: number;
  revision: string | null;
  scan: boolean;
}

export interface ClipOcrChange {
  folder: string;
  filename: string;
  id: string;
}

export function parsePageOcrChange(data: string): PageOcrChange | null {
  try {
    const change = JSON.parse(data) as Partial<PageOcrChange> | null;
    if (change && typeof change.folder === 'string' && typeof change.filename === 'string'
      && typeof change.pageIndex === 'number' && Number.isSafeInteger(change.pageIndex) && change.pageIndex >= 0
      && (change.revision === null || (typeof change.revision === 'string' && change.revision)) && typeof change.scan === 'boolean') {
      return { folder: change.folder, filename: change.filename, pageIndex: change.pageIndex, revision: change.revision, scan: change.scan };
    }
  } catch { /* Ignore invalid event data. */ }
  return null;
}

export function parseClipOcrChange(data: string): ClipOcrChange | null {
  try {
    const change = JSON.parse(data) as Partial<ClipOcrChange> | null;
    if (change && typeof change.folder === 'string' && typeof change.filename === 'string' && typeof change.id === 'string') {
      return { folder: change.folder, filename: change.filename, id: change.id };
    }
  } catch { /* Ignore invalid event data. */ }
  return null;
}
