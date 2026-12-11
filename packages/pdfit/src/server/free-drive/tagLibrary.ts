import { Router, type Request } from 'express';
import type { MetadataStore, TagIndexEntry, TagSummary, TaggedBookRecord } from '../../shared/index.js';
import { withDistinctTagColors } from '../../shared/tagColor.js';
import { DEFAULT_TAG_ICON, isTagIconName } from '../../shared/tagDetails.js';
import type { DriveEntry } from '../../common/protocol/free-drive/index.js';
import type { createDriveBookDetails } from './bookDetails.js';

export type LocalTagLibrary = Pick<MetadataStore, 'listTagSummaries' | 'listBooksByTag' | 'listTagIndex'>;

export function createDriveTagLibrary(
  local: LocalTagLibrary, drive: ReturnType<typeof createDriveBookDetails>, ownerFor: (request: Request) => string | null,
) {
  const router = Router();
  const summaries = async (owner: string | null): Promise<TagSummary[]> => {
    const [localTags, driveTags] = await Promise.all([local.listTagSummaries(), owner ? drive.tagSummaries(owner) : []]);
    const tags = new Map(localTags.map((tag) => [tag.name, tag]));
    for (const tag of driveTags) {
      const current = tags.get(tag.name);
      if (current) tags.set(tag.name, { ...current, bookCount: current.bookCount + tag.bookCount });
      else tags.set(tag.name, { ...tag, icon: isTagIconName(tag.icon) ? tag.icon : DEFAULT_TAG_ICON });
    }
    return withDistinctTagColors([...tags.values()]);
  };
  const bookRecord = (entry: DriveEntry): TaggedBookRecord => ({
    folder: entry.parentName ?? 'Google Drive', filename: entry.name, size: entry.size ?? 0, modified_at: entry.modifiedAt ?? '',
    tags: entry.details?.tags ?? [],
    freeDrive: {
      mountId: entry.mountId!, fileId: entry.id, folderId: entry.parentId,
      favorite: entry.details?.favorite ?? false, clipCount: entry.details?.clipCount ?? 0,
    },
  });

  router.get('/summary', async (req, res, next) => {
    try { res.json(await summaries(ownerFor(req))); } catch (error) { next(error); }
  });
  router.get('/:tag/books', async (req, res, next) => {
    const owner = ownerFor(req);
    const name = req.params.tag;
    try {
      const [books, driveBooks] = await Promise.all([local.listBooksByTag(name), owner ? drive.collection(owner, 'tags', name) : []]);
      res.json([...books, ...driveBooks.map(bookRecord)]);
    } catch (error) { next(error); }
  });
  router.get('/index', async (req, res, next) => {
    const owner = ownerFor(req);
    try {
      const [localIndex, tags, driveBooks] = await Promise.all([
        local.listTagIndex?.() ?? [], summaries(owner), owner ? drive.collection(owner, 'tags') : [],
      ]);
      const rows = new Map(localIndex.map((tag) => [tag.name, tag]));
      for (const tag of tags) {
        const row = rows.get(tag.name);
        if (row) rows.set(tag.name, { ...row, color: tag.color, icon: tag.icon });
        else rows.set(tag.name, { name: tag.name, color: tag.color, icon: tag.icon, books: [] });
      }
      for (const entry of driveBooks.map(bookRecord)) {
        for (const tag of entry.tags) rows.get(tag)?.books.push({ folder: entry.folder, filename: entry.filename, freeDrive: entry.freeDrive });
      }
      res.json([...rows.values()].filter((row): row is TagIndexEntry => row.books.length > 0));
    } catch (error) { next(error); }
  });
  return router;
}
