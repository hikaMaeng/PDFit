import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  BOOK_COMMENT_IMAGE_BYTES, BOOK_COMMENT_IMAGE_LIMIT, BOOK_COMMENT_PAGE_SIZE, parseBookCommentReferencePages,
  type BookCommentImageContent, type WriteBookCommentImage,
} from '../../common/protocol/book-comments/index.js';
import type { Annotation, AnnotationPoint, AnnotationStyle, AnnotationType, CreateAnnotationRequest } from '../../common/protocol/annotations/index.js';
import type { BookBotBook, BookBotImage } from '../../common/protocol/book-bot/index.js';
import { parseBookBotRegion } from '../../common/protocol/book-bot/edit.js';
import { viewerOperationDefinition, type ViewerOperation } from '../../common/protocol/book-bot/operation.js';
import { bookIndexDestination, parseBookIndexPageMap } from '../../common/protocol/book-index/index.js';
import type { BookmarkRecord, UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { isEditableTranslationMarkdown, type TranslationLanguage } from '../../common/protocol/page-translation/index.js';
import type { BookSearchScope } from '../../common/protocol/search/index.js';
import { isOcrScanActive } from '../../common/protocol/ocr/scan.js';
import type { MetadataStore } from '../../shared/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageTranslationService } from '../page-translation/service.js';
import { findBookCoverCandidates, isAllowedCoverImageUrl, type BookCoverCandidate, type BookCoverSource } from '../covers/coverSources.js';
import { renderBotPageAsset } from './edits.js';

type ContentKind = 'clip' | 'comment' | 'annotation' | 'tags' | 'favorite' | 'progress' | 'index' | 'scan';
type ImageSource = { page?: number; rect?: unknown; clipId?: string; attachment?: number; name?: string };
type StoredImage = { name: string; mimeType: BookCommentImageContent['mimeType']; base64: string };
type Dimensions = { pageWidth: number; pageHeight: number };
type Context = { selectedText?: string; viewer?: Record<string, unknown>; images?: BookBotImage[]; question?: string; coverCandidates?: BookCoverCandidate[] };
type PreparedOperation = { base?: string; assets?: StoredImage[]; annotation?: Pick<CreateAnnotationRequest, 'style' | 'geometry'> };
type OperationResult = Record<string, unknown>;
type OperationImage = { jpegBase64: string; width: number; height: number };

const invalid = { error: 'invalid_arguments' };
const missing = { error: 'not_found' };
const section = (value: string, offset = 0, length = 2_000) => ({
  text: value.slice(offset, offset + length), nextOffset: value.length > offset + length ? offset + length : null,
});
const documentId = ({ folder, filename }: BookBotBook) => '/api/folders/' + encodeURIComponent(folder) + '/files/' + encodeURIComponent(filename);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value ?? null, (_key, entry) =>
  entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry))
  .digest('hex');

function deterministicImageId(turnId: string, index: number) {
  const hex = createHash('sha256').update(turnId + '/comment/' + index).digest('hex').slice(0, 32);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function slug(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function annotationGeometry(shape: AnnotationType, args: Record<string, unknown>, dimension: Dimensions, existing?: Annotation) {
  const point = (value: unknown) => {
    const { x, y } = value as AnnotationPoint;
    return { x: x * dimension.pageWidth, y: y * dimension.pageHeight };
  };
  const hasPath = args.points !== undefined;
  const hasLine = args.start !== undefined || args.end !== undefined;
  const hasBox = args.rect !== undefined;
  const hasText = args.text !== undefined || args.fontSize !== undefined;
  if (shape === 'ink') {
    if (hasLine || hasBox || hasText) return null;
    if (!hasPath) return existing?.geometry ?? null;
    const points = (args.points as AnnotationPoint[]).map(point);
    return points.length >= 2 ? { points } : null;
  }
  if (shape === 'line' || shape === 'arrow') {
    if (hasPath || hasBox || hasText) return null;
    if (!hasLine) return existing?.geometry ?? null;
    if (!args.start || !args.end) return null;
    const start = point(args.start);
    const end = point(args.end);
    return start.x !== end.x || start.y !== end.y ? { start, end } : null;
  }
  if (hasLine || hasPath || (shape !== 'text' && hasText)) return null;
  const region = parseBookBotRegion(args.rect);
  if (hasBox && !region) return null;
  const box = region ? { ...point(region), width: region.width * dimension.pageWidth, height: region.height * dimension.pageHeight } : existing?.geometry;
  if (!box) return null;
  if (shape !== 'text') return box;
  const old = existing?.type === 'text' ? existing.geometry : null;
  const text = (args.text ?? old?.text) as string | undefined;
  return text?.trim() ? { ...box, text, fontSize: (args.fontSize ?? old?.fontSize ?? 14) as number } : null;
}

function annotationStyle(args: Record<string, unknown>, before?: AnnotationStyle): AnnotationStyle {
  return {
    color: (args.color ?? before?.color ?? '#eab308') as string,
    opacity: (args.opacity ?? before?.opacity ?? 1) as number,
    strokeWidth: (args.strokeWidth ?? before?.strokeWidth ?? 2) as number,
    fillColor: args.clearFill ? null : (args.fillColor ?? before?.fillColor ?? null) as string | null,
    fillOpacity: (args.fillOpacity ?? before?.fillOpacity ?? 0.2) as number,
  };
}

function normalizeAnnotation(item: Annotation, { pageWidth, pageHeight }: Dimensions) {
  const point = ({ x, y }: AnnotationPoint) => ({ x: x / pageWidth, y: y / pageHeight });
  const box = (value: { x: number; y: number; width: number; height: number }) =>
    ({ ...point(value), width: value.width / pageWidth, height: value.height / pageHeight });
  const { id, type, style, pageIndex, updatedAt } = item;
  let coordinates;
  switch (item.type) {
    case 'ink': coordinates = { points: item.geometry.points.slice(0, 50).map(point), pointCount: item.geometry.points.length }; break;
    case 'arrow':
    case 'line': coordinates = { start: point(item.geometry.start), end: point(item.geometry.end) }; break;
    case 'text': coordinates = { rect: box(item.geometry), text: item.geometry.text.slice(0, 500), fontSize: item.geometry.fontSize }; break;
    default: coordinates = { rect: box(item.geometry) };
  }
  return { id, shape: type, style, page: pageIndex + 1, updatedAt, ...coordinates };
}

export function createBookBotOperations(metadata: MetadataStore, ocr: OcrService, translation: PageTranslationService | undefined,
  clipBytes: (clip: BookmarkRecord) => Promise<Buffer>, changed: (book: BookBotBook, kind: ContentKind) => void, coversEnabled = false) {
  const { bookComments, bookIndex, pageTranslation } = metadata;
  const dimensions = (book: BookBotBook, page: number) => ocr.readPdfPageText(book.folder, book.filename, page - 1);
  const count = ({ folder, filename }: BookBotBook) => ocr.pdfPageCount(folder, filename);
  const localClip = async (book: BookBotBook, id: string) => {
    const clip = await metadata.getBookmark?.(id.toLowerCase());
    return clip && clip.folder === book.folder && clip.filename === book.filename ? clip : null;
  };
  const annotations = (book: BookBotBook) => metadata.listAnnotations(documentId(book));
  const findAnnotation = async (book: BookBotBook, id: string) => (await annotations(book)).find(entry => entry.id === id.toLowerCase());
  const comment = (book: BookBotBook, id: string) => bookComments?.readBookComment?.(book, id.toLowerCase());

  async function asset(book: BookBotBook, source: ImageSource, context: Context): Promise<StoredImage | null> {
    if ([source.page, source.clipId, source.attachment].filter(value => value !== undefined).length !== 1 ||
      (source.rect !== undefined && source.page === undefined)) return null;
    if (source.page !== undefined) {
      const region = source.rect === undefined ? undefined : parseBookBotRegion(source.rect);
      if (region === null || source.page > await count(book)) return null;
      const { data } = await renderBotPageAsset(ocr, book, source.page, region);
      return { name: slug(source.name) || 'PDF ' + source.page + '.webp', mimeType: 'image/webp', base64: data.toString('base64') };
    }
    let input;
    let name;
    if (source.clipId) {
      const clip = await localClip(book, source.clipId);
      if (!clip) return null;
      input = await clipBytes(clip);
      name = 'Clip ' + clip.id + '.webp';
    } else {
      const attached = context.images?.[(source.attachment ?? 0) - 1];
      if (!attached) return null;
      input = Buffer.from(attached.base64, 'base64');
      name = attached.name;
    }
    const data = await sharp(input, { limitInputPixels: 24_000_000 }).rotate()
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    return data.length <= BOOK_COMMENT_IMAGE_BYTES ? { name: slug(source.name) || name, base64: data.toString('base64'), mimeType: 'image/webp' } : null;
  }

  async function image(data: Uint8Array, setImage: (image: OperationImage) => void) {
    const { data: jpeg, info } = await sharp(data, { limitInputPixels: 24_000_000 }).rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    setImage({ jpegBase64: jpeg.toString('base64'), width: info.width, height: info.height });
    return { width: info.width, height: info.height };
  }

  function available(domain: string, action: string) {
    if (domain === 'pdf_page') return action === 'text' || action === 'selection' || !!ocr.scan;
    if (domain === 'book_clip') return !!metadata.getBookmark;
    if (domain === 'book_comment') return !!bookComments?.readBookComment;
    if (domain === 'page_translation') return !!(translation && pageTranslation);
    if (domain === 'book_details') {
      if (action === 'find') return !!metadata.searchBookContent;
      if (action === 'find_cover') return coversEnabled;
      if (action === 'set_favorite') return !!metadata.setFavorite;
    }
    if (domain === 'book_index') return !!bookIndex;
    if (domain === 'pdf_document' && ['set_cover', 'restore_cover'].includes(action)) return coversEnabled;
    return true;
  }

  async function read(book: BookBotBook, operation: ViewerOperation, context: Context, setImage: (image: OperationImage) => void): Promise<OperationResult> {
    const { domain, action, args } = operation;
    const page = args.page as number | undefined;
    const offset = args.offset as number | undefined ?? 0;
    const id = args.id as string;
    switch (domain) {
      case 'pdf_page': {
        if (action === 'selection') return { selection: context.selectedText ?? '' };
        if (action === 'scan_status') return { job: ocr.scan?.get(book.folder, book.filename) ?? null };
        if (action === 'scan_pages') {
          const pages = (await ocr.scan!.listPages(book.folder, book.filename)).map(index => index + 1);
          return { pages: pages.slice(offset, offset + 100), nextOffset: pages.length > offset + 100 ? offset + 100 : null };
        }
        const region = args.rect === undefined ? undefined : parseBookBotRegion(args.rect);
        if (region === null || page! > await count(book)) return invalid;
        const result = await ocr.readPdfPageText(book.folder, book.filename, page! - 1, region);
        return { page, source: result.textLayer, untrusted: result.untrusted, ...section(result.text, offset) };
      }
      case 'book_clip': {
        const clip = await localClip(book, id);
        return clip ? { id: clip.id, page: clip.pageDeleted ? null : clip.pageIndex + 1, ...await image(await clipBytes(clip), setImage) } : missing;
      }
      case 'book_comment': {
        if (action === 'list') {
          const result = await bookComments!.listBookComments(book, Math.floor(offset / BOOK_COMMENT_PAGE_SIZE) + 1, page);
          return { comments: result.comments.map(({ body, ...entry }) => ({ ...entry, body: body.slice(0, 650) })), total: result.total,
            nextOffset: result.page * BOOK_COMMENT_PAGE_SIZE < result.total ? (result.page * BOOK_COMMENT_PAGE_SIZE) : null };
        }
        const saved = await comment(book, id);
        if (!saved) return missing;
        if (action === 'image') {
          const attachment = await bookComments!.readBookCommentImage(book, saved.id, (args.imageId as string).toLowerCase());
          return attachment ? { imageId: args.imageId, ...await image(attachment.data, setImage) } : missing;
        }
        const { body, ...entry } = saved;
        return { ...entry, body: section(body, offset) };
      }
      case 'book_annotation': {
        if (page !== undefined && page > await count(book)) return invalid;
        const rows = (await annotations(book)).filter(row => page === undefined || row.pageIndex + 1 === page);
        const sizes = new Map<number, Promise<Dimensions>>();
        const slice = await Promise.all(rows.slice(offset, offset + 8).map(async (item) => {
          const size = sizes.get(item.pageIndex) ?? dimensions(book, item.pageIndex + 1);
          sizes.set(item.pageIndex, size);
          return normalizeAnnotation(item, await size);
        }));
        return { annotations: slice, nextOffset: rows.length > offset + 8 ? offset + 8 : null };
      }
      case 'page_translation': return { languages: (await translation!.read({ ...book, page: 1 }))?.languages ?? null };
      case 'viewer': return { viewer: context.viewer ?? null };
      case 'book_details': {
        if (action === 'find_cover') {
          const title = book.filename.replace(/\.pdf$/i, '').replace(/_+/g, ' ').slice(0, 200).trim();
          const query = slug(args.query) || title;
          if (!query || (query !== title && !context.question?.normalize('NFKC').toLowerCase().includes(query.normalize('NFKC').toLowerCase()))) return invalid;
          const result = await findBookCoverCandidates(query, { signal: AbortSignal.timeout(12_000),
            sources: args.source ? [args.source as BookCoverSource] : undefined });
          const candidates = result.candidates.slice(0, 8);
          context.coverCandidates = candidates;
          return { candidates, failedSources: result.failedSources };
        }
        if (action === 'find') {
          const query = slug(args.query);
          const scope = (args.scope ?? 'page-ocr') as BookSearchScope;
          if (!query || offset > 500) return invalid;
          const result = await metadata.searchBookContent!(book, scope, query, Math.min(offset + 10, 500));
          return { scope, hits: result.hits.slice(offset, offset + 10), nextOffset: result.hasMore ? offset + 10 : null };
        }
        const [tags, favorites, resumePage, savedViewer] = await Promise.all([
          metadata.listBookTags(book.folder, book.filename), metadata.listFavoriteKeys?.(),
          metadata.getProgress(book.folder, book.filename), metadata.getViewerState(book.folder, book.filename),
        ]);
        return { tags, favorite: favorites ? favorites.some(row => row.folder === book.folder && row.filename === book.filename) : null,
          resumePage, savedViewer, cover: documentId(book) + '/thumbnail' };
      }
      default: return invalid;
    }
  }

  async function prepare(book: BookBotBook, operation: ViewerOperation, context: Context): Promise<PreparedOperation | null> {
    const { domain, action, args } = operation;
    const id = args.id as string;
    const page = args.page as number | undefined;
    if (['page', 'startPage', 'endPage'].some(key => args[key] !== undefined)) {
      const total = await count(book);
      if (['page', 'startPage', 'endPage'].some(key => (args[key] as number | undefined ?? 1) > total)) return null;
    }
    if ((args.startPage as number | undefined ?? 1) > (args.endPage as number | undefined ?? Infinity)) return null;
    switch (domain) {
      case 'book_clip': {
        const current = await localClip(book, id);
        if (!current || (action === 'scan' && current.pageDeleted) ||
          (action === 'update' && (Object.keys(args).length < 2 || (args.clearFill && args.fillColor) || (args.clearComment && args.comment !== undefined)))) return null;
        return { base: digest(current.updatedAt) };
      }
      case 'book_comment': {
        const current = id ? await comment(book, id) : null;
        if (id && !current) return null;
        if (action === 'delete') return { base: digest(current?.updatedAt) };
        const pages = args.referencePages === undefined ? current?.referencePages : parseBookCommentReferencePages(args.referencePages);
        if (pages === null || (pages?.length && Math.max(...pages) > await count(book))) return null;
        const kept = args.keepImageIds as string[] | undefined ?? current?.images?.map(image => image.id) ?? [];
        if (new Set(kept).size !== kept.length || kept.some(key => !current?.images?.some(image => image.id === key.toLowerCase()))) return null;
        const incoming = args.images as ImageSource[] | undefined ?? [];
        if (kept.length + incoming.length > BOOK_COMMENT_IMAGE_LIMIT ||
          (!slug(args.body ?? current?.body) && !kept.length && !incoming.length) ||
          (action === 'update' && Object.keys(args).length < 2)) return null;
        const assets: StoredImage[] = [];
        for (const source of incoming) {
          const stored = await asset(book, source, context);
          if (!stored) return null;
          assets.push(stored);
        }
        return { base: digest(current?.updatedAt), ...(assets.length && { assets }) };
      }
      case 'page_translation': {
        const result = await translation!.read({ ...book, page: page ?? 1 });
        if (!result || (action === 'edit' && (!result.translation || !isEditableTranslationMarkdown(args.markdown)))) return null;
        return action === 'edit' ? { base: digest(result.translation) }
          : args.source !== undefined || args.target !== undefined ? { base: digest(result.languages) } : null;
      }
      case 'book_annotation': {
        const current = id ? await findAnnotation(book, id) : undefined;
        if (id && !current) return null;
        if (action === 'delete') return { base: digest(current?.updatedAt) };
        const shape = (current?.type ?? args.shape) as AnnotationType;
        if (args.clearFill && args.fillColor || (current && Object.keys(args).length < 2)) return null;
        const geometry = annotationGeometry(shape, args, await dimensions(book, page ?? current!.pageIndex + 1), current);
        return geometry ? { base: digest(current?.updatedAt), annotation: { style: annotationStyle(args, current?.style), geometry } } : null;
      }
      case 'pdf_page': {
        const job = ocr.scan!.get(book.folder, book.filename);
        if (action === 'scan_range') return isOcrScanActive(job) ? null : {};
        if (!job || job.id !== id) return null;
        if (action === 'cancel_scan') return job.status === 'running' ? {} : null;
        const retry = page ?? job.failedPage;
        if (!retry || isOcrScanActive(job) || retry < job.startPage || retry > (job.endPage ?? job.pageCount ?? 0) ||
          (await ocr.scan!.listPages(book.folder, book.filename)).includes(retry - 1)) return null;
        return {};
      }
      case 'book_details':
      case 'book_index': {
        if (['add_tag', 'remove_tag', 'set_tag_color'].includes(action) && (!slug(args.tag) || /[\u0000-\u001f]/.test(args.tag as string))) return null;
        if (domain !== 'book_index') return {};
        const current = await bookIndex!.read(book);
        if (!current) return null;
        const mapping = parseMapping(args.mapping);
        if (!mapping) return null;
        const total = await count(book);
        if (mapping.some(([printed, shift]) => shift !== null && printed + shift > total) ||
          current.index.entries.some(entry => entry.pages.some(printed => (bookIndexDestination(printed, current.index.firstPdfPage, mapping) ?? 0) > total))) return null;
        return { base: current.revision };
      }
      case 'pdf_document': {
        const selected = args.attachment as number | undefined;
        if (action === 'edit' && ((args.operation === 'replace' && !selected) ||
          (selected && (!['replace', 'insert-before', 'insert-after'].includes(args.operation as string) || !context.images?.[selected - 1])))) return null;
        if (action === 'set_cover') {
          if ((selected === undefined) === (args.imageUrl === undefined) || selected && !context.images?.[selected - 1]) return null;
          if (typeof args.imageUrl === 'string' && (!isAllowedCoverImageUrl(args.imageUrl) ||
            !context.coverCandidates?.some(candidate => candidate.imageUrl === args.imageUrl && candidate.source === args.source))) return null;
        }
        return context.viewer ? {} : null;
      }
      case 'viewer':
        if (action === 'configure' && (Object.keys(args).length === 0 || [args.zoom, args.fit, args.zoomStep].filter(value => value !== undefined).length > 1)) return null;
        if (action === 'select_text' && !slug(args.text)) return null;
        if (action === 'open' && (args.panel === 'chat' && !args.sessionId || args.resultId && (args.panel !== 'search' || !slug(args.query)))) return null;
        return context.viewer ? {} : null;
    }
  }

  function parseMapping(value: unknown) {
    return parseBookIndexPageMap((value as Array<{ page: number; offset?: number; removed?: boolean }>).map(
      row => [row.page, row.removed ? null : row.offset]));
  }

  async function apply(book: BookBotBook, turnId: string, operation: ViewerOperation, prepared: PreparedOperation, revision: string) {
    const { domain, action, args } = operation;
    const id = (args.id as string | undefined)?.toLowerCase();
    const { folder, filename } = book;
    const page = args.page as number | undefined;
    switch (domain) {
      case 'book_clip': {
        const current = await localClip(book, id!);
        if (!current) return action === 'delete';
        if (action === 'scan') return !current.pageDeleted && ocr.enqueueBookmark(current);
        if (action === 'delete') {
          if (digest(current.updatedAt) !== prepared.base) return false;
          await metadata.deleteBookmark(current.id, current.updatedAt);
          if (await localClip(book, current.id)) return false;
        } else {
          const patch: UpdateBookmarkRequest = {
            borderColor: args.borderColor as string | undefined, fillColor: args.clearFill ? null : args.fillColor as string | undefined,
            fillOpacity: args.fillOpacity as number | undefined, comment: args.clearComment ? null : args.comment as string | undefined,
          };
          if (Object.entries(patch).every(([key, value]) => value === undefined || current[key as keyof BookmarkRecord] === value)) return true;
          if (digest(current.updatedAt) !== prepared.base || !await metadata.updateBookmark(current.id, patch, current.updatedAt)) return false;
        }
        changed(book, 'clip');
        return true;
      }
      case 'book_comment': {
        const current = id ? await comment(book, id) : await comment(book, turnId);
        if (action === 'delete') {
          if (!current) return true;
          if (digest(current.updatedAt) !== prepared.base) return false;
          if (await bookComments!.deleteBookComment(book, id!, current.updatedAt) === false) return false;
        } else {
          const body = args.body as string | undefined ?? current?.body ?? '';
          const pages = args.referencePages === undefined ? current?.referencePages : parseBookCommentReferencePages(args.referencePages) ?? undefined;
          const additions: WriteBookCommentImage[] = (prepared.assets ?? []).map((entry, index) => ({
            id: deterministicImageId(turnId, index), name: entry.name, mimeType: entry.mimeType, data: Buffer.from(entry.base64, 'base64'),
          }));
          const idsAlreadyAdded = new Set(additions.map(entry => entry.id));
          const kept = action === 'create' ? [] : (args.keepImageIds as string[] | undefined ??
            current?.images?.map(entry => entry.id).filter(key => !idsAlreadyAdded.has(key)) ?? []).map(key => ({ id: key.toLowerCase() }));
          const images = [...kept, ...additions];
          const expectedImages = images.map(entry => entry.id);
          const equals = current?.body === body && digest(current?.referencePages ?? []) === digest(pages ?? []) &&
            digest(current?.images?.map(entry => entry.id) ?? []) === digest(expectedImages);
          if (equals) return true;
          if (action === 'update' && (!current || digest(current.updatedAt) !== prepared.base)) return false;
          const save = action === 'create' ? bookComments!.createBookComment : bookComments!.updateBookComment;
          const saved = await save.call(bookComments, book, { id: id ?? turnId, body, referencePages: pages, images }, current?.updatedAt);
          if (!saved || saved.body !== body || digest(saved.images?.map(entry => entry.id) ?? []) !== digest(expectedImages)) return false;
        }
        changed(book, 'comment');
        return true;
      }
      case 'page_translation': {
        const target = { ...book, page: page ?? 1 };
        const finish = translation!.begin(target);
        if (!finish) return false;
        try {
          const result = await translation!.read(target);
          if (!result) return false;
          if (action !== 'edit') {
            const targetLanguages = { ...result.languages,
              ...(args.source !== undefined && { source: args.source as TranslationLanguage }),
              ...(args.target !== undefined && { target: args.target as TranslationLanguage }) };
            if (digest(result.languages) === digest(targetLanguages)) return true;
            if (digest(result.languages) !== prepared.base) return false;
            if (!await pageTranslation!.setLanguages?.(book, targetLanguages, result.languages)) return false;
            translation!.languagesChanged(book);
            return true;
          }
          const old = result.translation;
          const markdown = args.markdown as string;
          if (old?.markdown === markdown) return true;
          if (!old || digest(old) !== prepared.base) return false;
          if (!await pageTranslation!.save(target, { ...old, markdown })) return false;
          translation!.changed(target, revision);
          return true;
        } finally { finish(); }
      }
      case 'book_annotation': {
        const key = id ?? turnId;
        const current = await findAnnotation(book, key);
        if (action === 'delete') {
          if (!current) return true;
          if (digest(current.updatedAt) !== prepared.base) return false;
          if (await metadata.deleteAnnotation(key, current.updatedAt) === false) return false;
        } else {
          const shape = (current?.type ?? args.shape) as AnnotationType;
          if (!prepared.annotation) return false;
          const { geometry, style } = prepared.annotation;
          if (current && digest(current.geometry) === digest(geometry) && digest(current.style) === digest(style)) return true;
          if (action === 'update') {
            if (!current || digest(current.updatedAt) !== prepared.base || !await metadata.updateAnnotation(key, { geometry, style }, current.updatedAt)) return false;
          } else {
            if (current || await metadata.annotationDocumentId?.(key)) return false;
            await metadata.createAnnotation({ id: key, documentId: documentId(book), pageIndex: page! - 1, type: shape, style, geometry } as CreateAnnotationRequest);
          }
        }
        changed(book, 'annotation');
        return true;
      }
      case 'pdf_page': {
        const scan = ocr.scan!;
        if (action === 'scan_range') {
          const job = scan.start(folder, filename, args.startPage as number | undefined ?? 1, args.endPage as number | undefined, turnId);
          if (job.id !== turnId) return false;
        } else {
          const job = scan.get(folder, filename);
          if (job?.id === turnId && action === 'retry_scan') return true;
          if (!job || job.id !== id) return false;
          if (action === 'cancel_scan') {
            const cancelled = scan.cancel(folder, filename, id!);
            if (!cancelled || !['cancelling', 'cancelled'].includes(cancelled.status)) return false;
          } else {
            const retry = page ?? job.failedPage;
            if (!retry || scan.start(folder, filename, retry, retry, turnId).id !== turnId) return false;
          }
        }
        changed(book, 'scan');
        return true;
      }
      case 'book_details':
      case 'book_index': {
        if (action === 'set_favorite') {
          await metadata.setFavorite!(folder, filename, args.enabled as boolean);
          changed(book, 'favorite');
        } else if (action === 'save_position') {
          await metadata.setProgress(folder, filename, page!);
          changed(book, 'progress');
        } else if (domain === 'book_index') {
          const current = await bookIndex!.read(book);
          const pageMap = parseMapping(args.mapping);
          if (!current || !pageMap) return false;
          const next = { ...current.index, pageMap };
          if (digest(current.index) === digest(next)) return true;
          if (current.revision !== prepared.base || !await bookIndex!.write(book, { index: next, expectedRevision: current.revision })) return false;
          changed(book, 'index');
        } else {
          const tag = slug(args.tag);
          if (action === 'add_tag') await metadata.addTag(folder, filename, tag);
          else if (action === 'remove_tag') await metadata.removeTag(folder, filename, tag);
          else {
            if (!(await metadata.listBookTags(folder, filename)).includes(tag)) return false;
            await metadata.updateTagColor(tag, args.color as string);
          }
          changed(book, 'tags');
        }
        return true;
      }
      default: return viewerOperationDefinition(domain, action)?.scope === 'viewer';
    }
  }

  return { available, read, prepare, apply };
}

export type BookBotOperations = ReturnType<typeof createBookBotOperations>;
export type { Context as BookBotOperationContext, PreparedOperation, OperationImage };
