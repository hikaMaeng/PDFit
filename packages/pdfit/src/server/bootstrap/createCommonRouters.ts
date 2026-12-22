import { LibraryOfflineError } from '../services/libraryVolume.js';
import type { Router } from 'express';
import type { EventEmitter } from 'node:events';
import type { MetadataStore } from '../../shared/index.js';
import { createEventsRouter } from '../api/events/index.js';
import { createFoldersRouter } from '../api/folders/index.js';
import type { HandleLibraryUpload } from '../routes/folders.js';
import { createProgressRouter } from '../api/progress/index.js';
import { createTagsRouter } from '../api/tags/index.js';
import { createSearchRouter } from '../api/search/index.js';
import { SEARCH_PATH } from '../../common/protocol/search/index.js';
import { createFavoritesMount } from '../api/favorites/index.js';
import { createTagFoldersRouter } from '../api/tag-folders/index.js';
import { TAG_FOLDERS_PATH } from '../../common/protocol/tagFolders/index.js';
import { createViewerStateRouter } from '../api/viewer-state/index.js';
import { createOutlinesRouter } from '../routes/outlines.js';
import { createBookIndexRouter } from '../routes/bookIndex.js';
import { BOOK_INDEX_PATH } from '../../common/protocol/book-index/index.js';
import { createBookmarksRouter } from '../api/bookmarks/index.js';
import { createAnnotationsRouter } from '../api/annotations/index.js';
import { createBookCommentsRouter } from '../routes/bookComments.js';
import { BOOK_COMMENTS_PATH } from '../../common/protocol/book-comments/index.js';
import { createFilesystemService } from '../services/filesystem.js';
import { createPdfFileCache } from '../services/pdfFileCache.js';
import type { WorkspaceMemoryCache } from '../services/workspaceMemoryCache.js';
import { createWatcher } from '../services/watcher.js';
import { createLibraryFileOperations, type LibraryFileOperations } from '../services/libraryFileOperations.js';
import express from 'express';
import path from 'node:path';
import type { MetadataStoreResolver } from '../routes/metadataStoreResolver.js';
import type { BookTagSuggestionProvider } from '../services/tagSuggestion.js';
import { createYes24PublicBookLookup } from '../services/tagSuggestion.js';
import type { AutomaticTagUsage } from '../routes/tags.js';
import { createTasksRouter } from '../api/tasks/index.js';
import { createPdfitTaskScheduler, type PdfitTaskSchedulerOptions } from '../tasks/backgroundTasks.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { ThumbnailValidators } from '../thumbnails/validators.js';
import { createThumbnailStore } from '../thumbnails/thumbnailStore.js';
import { createThumbnailService, THUMBNAIL_TASK_TYPE } from '../thumbnails/thumbnailTask.js';
import { createCoverOverrideStore, type CoverOverrideStore } from '../covers/coverOverrideStore.js';
import { createCoversRouter } from '../routes/covers.js';
import fs from 'node:fs';
import { createOcrService, PAGE_TEXT_TASK_TYPE, type OcrService } from '../ocr/ocrService.js';
import { CALENDAR } from '../../common/protocol/calendar/index.js';
import { createCalendarRouter } from '../calendar/router.js';
import { createOcrRouter } from '../routes/ocr.js';
import { PAGE_SPEECH_PATH } from '../../common/protocol/ocr/speech.js';
import { createPageSpeechRouter, type PageSpeechOptions } from '../page-speech/router.js';
import { createPageSpeechAudioCache } from '../page-speech/audioCache.js';
import type { VisionOcrServer } from '../ocr/visionOcr.js';
import { thumbnailSourceStamp } from '../thumbnails/thumbnailStore.js';
import type { BookmarkOcrQueue } from '../api/bookmarks/index.js';
import { BOOK_BOT_PATH } from '../../common/protocol/book-bot/index.js';
import { createBookBotRouter, type BookBotOptions } from '../book-bot/router.js';
import { searchDuckDuckGo } from '../book-bot/webSearch.js';
import { SEMANTIC_SEARCH_PATH } from '../../common/protocol/embedding-search/index.js';
import type { EmbeddingService } from '../embedding/service.js';
import { createPageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { pageRevisionMetadata } from '../pdf-page-edit/metadata.js';
import type { PdfPreviewRenderer } from '../pdf-preview/service.js';
import { localPdfStat } from '../pdf-page-edit/localFile.js';
import { createBookBotEdits } from '../book-bot/edits.js';
import { createBookBotOperations } from '../book-bot/operations.js';
import { PAGE_TRANSLATION_CHANGE_EVENT, PAGE_TRANSLATION_PATH } from '../../common/protocol/page-translation/index.js';
import { createPageTranslationRouter, type PageTranslationOptions } from '../page-translation/router.js';
import { createPageTranslationService } from '../page-translation/service.js';
import { BOOKSTORE_LINKS_PATH } from '../../common/protocol/bookstore-links/index.js';
import { createBookstoreLinksService } from '../bookstore-links/service.js';

import { STUDY_COMIC_PATH, STUDY_EDUCATION_PATH } from '../../common/protocol/study-comic/index.js';
import { createStudyComicRouter, type StudyComicOptions } from '../study-comic/router.js';
import { createStudyBatchRouter } from '../study-comic/batchRouter.js';
import { createStudyEducationRouter } from '../study-comic/educationRouter.js';
import { createComicSource } from '../study-comic/source.js';

export interface PdfitServerRouterMount {
  path: string;
  router: Router;
}

export interface PdfitCommonRouterAssembly {
  routers: PdfitServerRouterMount[];
  filesystem: ReturnType<typeof createFilesystemService>;
  closePdfCache(): Promise<void>;
  watcher: ReturnType<typeof createWatcher>;
  fileOperations?: LibraryFileOperations;
  readyForFileChange?: (book: { folder: string; filename: string }) => Promise<void>;
  /** Present when `backgroundTasks` was configured. */
  tasks?: TaskSchedulerPort;
  registrationScans?: OcrService['registrations'];
}

/**
 * Periodic background work for the local runtime. Omit to run without it. The scheduler
 * settings are the shared ones; a hosted runtime builds its scheduler with the same
 * `createPdfitTaskScheduler` and registers its own jobs.
 */
export interface PdfitBackgroundTaskOptions extends PdfitTaskSchedulerOptions {
  /** Shared scheduler port supplied by runtimes with isolated account scopes. */
  scheduler?: TaskSchedulerPort;
  /** Directory for generated first-page thumbnails. */
  thumbnailRoot: string;
  /** Set false to build the scheduler without starting its timers. */
  autoStart?: boolean;
  /** Cached page OCR results. Default: `ocr` beside `thumbnailRoot`. */
  ocrCacheRoot?: string;
  /**
   * Vision model for clips and pages without a PDF text layer, resolved on every use.
   * Without it, such areas are marked `unavailable`; text-layer OCR still runs.
   */
  resolveVisionServer?: () => Promise<VisionOcrServer | null>;
  requestVision?: typeof fetch;
  embedding?: EmbeddingService;
}

/** Builds the canonical PDFit metadata, bookmark, viewer-state, and event routes. */
export function createPdfitMetadataRouterMounts(
  metadataStore: MetadataStoreResolver,
  eventBus: EventEmitter,
  suggestBookTags?: BookTagSuggestionProvider,
  automaticTagUsage?: AutomaticTagUsage,
  bookmarkOcr?: BookmarkOcrQueue,
  autoTagConcurrency?: () => number,
  catalog?: import('../postgres/readerCatalog.js').ReaderCatalog,
): PdfitServerRouterMount[] {
  return [
    { path: '/api/progress', router: createProgressRouter(metadataStore) },
    { path: '/api/tags', router: createTagsRouter(metadataStore, suggestBookTags, automaticTagUsage, autoTagConcurrency) },
    createFavoritesMount(metadataStore, eventBus),
    { path: TAG_FOLDERS_PATH, router: createTagFoldersRouter(metadataStore, eventBus) },
    { path: SEARCH_PATH, router: createSearchRouter(metadataStore) },
    { path: '/api/events', router: createEventsRouter(eventBus) },
    { path: '/api/viewer-state', router: createViewerStateRouter(metadataStore) },
    { path: '/api/outlines', router: createOutlinesRouter(metadataStore, undefined, catalog) },
    { path: BOOK_INDEX_PATH, router: createBookIndexRouter(metadataStore) },
    { path: '/api/bookmarks', router: createBookmarksRouter(metadataStore, bookmarkOcr) },
    { path: '/api/annotations', router: createAnnotationsRouter(metadataStore) },
    { path: BOOK_COMMENTS_PATH, router: createBookCommentsRouter(metadataStore) },
  ];
}

export function createPdfitCommonRouterAssembly(options: {
  metadataStore: MetadataStore;
  readerCatalog?: import('../postgres/readerCatalog.js').ReaderCatalog;
  booksRoot: string;
  bookmarkAssetRoot?: string;
  legacyBookmarkAssets?: boolean;
  strictLocalPaths?: boolean;
  booksRootName?: string;
  watcherEnabled?: boolean;
  maxUploadBytes?: number;
  handleUpload?: (filesystem: ReturnType<typeof createFilesystemService>) => HandleLibraryUpload;
  pdfCacheRoot?: string;
  pagePreview?: PdfPreviewRenderer;
  memoryCache?: WorkspaceMemoryCache;
  onPhysicalSourceChange?: () => void;
  suggestBookTags?: BookTagSuggestionProvider;
  autoTagConcurrency?: () => number;
  backgroundTasks?: PdfitBackgroundTaskOptions;
  bookBot?: BookBotOptions;
  pageTranslation?: PageTranslationOptions;
  pageSpeech?: PageSpeechOptions;
  studyComic?: StudyComicOptions;
}): PdfitCommonRouterAssembly {
  const catalog = options.readerCatalog;
  const filesystem = createFilesystemService(options.booksRoot, options.booksRootName, undefined, options.strictLocalPaths);
  if (!catalog) filesystem.ensureBooksRoot();
  const bookmarkAssetRoot = path.resolve(options.bookmarkAssetRoot ?? path.resolve(options.booksRoot, '..', 'bookmarks'));
  const legacyBookmarkAssetRoot = path.resolve(options.booksRoot, '..', '..', 'bookmarks');

  const pdfCache = options.pdfCacheRoot ? createPdfFileCache(options.pdfCacheRoot, filesystem.volume, {
    checkSourcePath: filesystem.checkLocalPath,
    memoryCache: options.memoryCache,
  }) : undefined;
  const watcher = createWatcher({
    booksRoot: options.booksRoot,
    rootFolderName: filesystem.rootFolderName,
    resolveFolderPath: filesystem.getFolderPath,
    metadataStore: options.metadataStore,
    watchDirectories: options.watcherEnabled,
    catalogOnly: !!catalog,
    volume: filesystem.volume,
    pdfCache,
  });

  if (options.watcherEnabled ?? true) {
    watcher.start();
  }

  // One scheduler and one worker pool serve every periodic job. A job is added by
  // registering its definition here; thumbnails are the first.
  let tasks: TaskSchedulerPort | undefined;
  let bookstoreLinks: ReturnType<typeof createBookstoreLinksService> | undefined;
  let thumbnails: ReturnType<typeof createThumbnailService> | undefined;
  // Real-book covers live beside the rendered thumbnails and exist wherever they do.
  let covers: CoverOverrideStore | undefined;
  let ocr: OcrService | undefined;
  const speechAudio = options.backgroundTasks && options.pageSpeech
    ? options.pageSpeech.audioCache ?? createPageSpeechAudioCache(path.join(path.dirname(options.backgroundTasks.thumbnailRoot), 'speech-audio'), catalog)
    : undefined;
  let fileOperations: LibraryFileOperations | undefined;
  const journal = options.metadataStore.pageEditJournal;
  const pageEdits = journal && createPageEditCoordinator(filesystem, journal, () => ocr, (event) => {
    watcher.bus.emit('page-edited', event);
    watcher.bus.emit('change', 'folders-changed');
    watcher.bus.emit('change', 'bookmarks-changed');
  }, pdfCache?.invalidate, catalog);
  if (options.backgroundTasks) {
    const background = options.backgroundTasks;
    const scheduler = background.scheduler ?? createPdfitTaskScheduler(background);
    if (options.metadataStore.bookstoreLinks) {
      const links = createBookstoreLinksService(options.metadataStore.bookstoreLinks, scheduler);
      bookstoreLinks = links;
      watcher.bus.on('change', (change) => { if (change === 'folders-changed') links.wake(); });
      if (background.autoStart ?? true) links.wake();
    }
    const diskCovers = createCoverOverrideStore(path.join(background.thumbnailRoot, 'covers'));
    covers = catalog ? {
      ...diskCovers,
      list: () => catalog.listCovers(),
      async set(...args) {
        const record = await diskCovers.set(...args);
        await catalog.setCover(record, record);
        return record;
      },
      async remove(folder, filename) {
        const removed = await diskCovers.remove(folder, filename);
        await catalog.setCover({ folder, filename }, null);
        return removed;
      },
      // The database has already renamed the book when the worker moves bytes.
      // Bind get/set/remove to the physical store for the old path.
      async move(from, to) {
        const moved = await diskCovers.move(from, to);
        if (moved) {
          const record = await diskCovers.get(to.folder, to.filename);
          if (record) {
            const { path: _image, ...meta } = record;
            // Folder moves publish their metadata after moving the images.
            await catalog.setCover(await catalog.book(to) ? to : from, meta);
          }
        }
        return moved;
      },
    } : diskCovers;
    thumbnails = createThumbnailService({
      catalog,
      importCovers: catalog && (() => catalog.importOnce('covers', async () => {
        for (const record of await diskCovers.list()) await catalog.setCover(record, record, true);
        watcher.bus.emit('change', 'covers-changed');
      })),
      booksRoot: options.booksRoot,
      rootFolderName: filesystem.rootFolderName,
      volume: filesystem.volume,
      checkLocalPath: filesystem.checkLocalPath,
      store: createThumbnailStore(background.thumbnailRoot),
      submit: (task) => scheduler.submit(THUMBNAIL_TASK_TYPE, task),
      log: (message) => console.log(`[tasks] ${message}`),
    });
    scheduler.register(thumbnails.definition);
    const store = options.metadataStore;
    if (store.libraryFileOperations) {
      fileOperations = createLibraryFileOperations(store.libraryFileOperations, filesystem, watcher, scheduler,
        covers, pdfCache, options.onPhysicalSourceChange, !!catalog);
    }
    const sourceStamps = async (sourcePath: string) => {
      const stat = await filesystem.volume.run(async () => {
        await filesystem.checkLocalPath?.(sourcePath);
        return fs.promises.stat(sourcePath);
      });
      if (!stat.isFile()) throw Object.assign(new Error('File not found.'), { code: 'ENOENT' });
      // Keep legacy cache names and match the Date used by the library index.
      return { cacheStamp: thumbnailSourceStamp(stat.mtimeMs, stat.size), stamp: thumbnailSourceStamp(stat.mtime.getTime(), stat.size) };
    };
    const resolveStampedSource = async (folder: string, filename: string, reportVolumeFailure = false) => {
      try {
        if (await journal?.pending({ folder, filename })) return null;
        const sourcePath = fileOperations
          ? await fileOperations.readablePath({ folder, filename: path.basename(filename) })
          : path.resolve(filesystem.getFolderPath(folder), path.basename(filename));
        return { sourcePath, ...await sourceStamps(sourcePath) };
      } catch (error) {
        if (reportVolumeFailure && error instanceof LibraryOfflineError) throw error;
        return null;
      }
    };
    ocr = createOcrService({
      catalog,
      catalogPath: (folder, filename) => filesystem.getFilePath(folder, filename),
      resolveSourcePath: async (...args) => (await resolveStampedSource(...args))?.sourcePath ?? null,
      resolveStampedSource,
      sourceStamps,
      submit: (task) => scheduler.submit(PAGE_TEXT_TASK_TYPE, task),
      registrationScans: store.registrationScans,
      resolveVisionServer: background.resolveVisionServer,
      request: background.requestVision,
      onBookmarkModelProgress: () => watcher.bus.emit('change', 'bookmarks-changed'),
      onBookmarkChanged: (event) => watcher.bus.emit('clip-ocr.changed', event),
      onPageChanged: (event) => watcher.bus.emit('page-ocr.changed', event),
      recoverPageEdits: pageEdits?.sweep,
      cacheRoot: background.ocrCacheRoot ?? path.join(path.dirname(background.thumbnailRoot), 'ocr'),
      memoryCache: options.memoryCache,
      speechAudio,
      resolveSpeech: options.pageSpeech?.resolveSpeech,
      pageSearchIndex: store.savePageOcrText ? {
        listBooks: () => store.listTrackedBooks(),
        ...(background.embedding && {
          prepareCacheLookup: () => background.embedding!.store.prepareCacheBooks(),
          findCacheBook: (hash: string) => background.embedding!.store.findCacheBook(hash),
        }),
        save: store.savePageOcrText.bind(store),
        readPage: store.readPageOcrText?.bind(store),
        removePage: store.removePageOcrText?.bind(store),
        listPages: store.listPageOcrIndexes?.bind(store),
      } : undefined,
      bookmarks: store.getBookmark && store.listBookmarksWithOcrStatus && store.setBookmarkOcr ? {
        getBookmark: (id) => store.getBookmark!(id),
        listBookmarksWithOcrStatus: (status, limit) => store.listBookmarksWithOcrStatus!(status, limit),
        setBookmarkOcr: async (id, value, imageUrl) => {
          const saved = await store.setBookmarkOcr!(id, value, imageUrl);
          if (saved && value.status !== 'pending') watcher.bus.emit('change', 'bookmarks-changed');
          return saved;
        },
        // imageUrl is `/api/bookmark-assets/<image_path>`; the file sits under the asset root.
        imagePath: (bookmark) => path.join(bookmarkAssetRoot, decodeURIComponent(bookmark.imageUrl.replace(/^\/api\/bookmark-assets\//, ''))),
      } : undefined,
      log: (message) => console.log(`[ocr] ${message}`),
    });
    scheduler.register(ocr.definition);
    const registrations = ocr.registrations;
    if (registrations) {
      watcher.bus.on('change', (change) => { if (change === 'folders-changed') registrations.wake(); });
      if (background.autoStart ?? true) registrations.wake();
    }
    background.embedding?.register(scheduler);
    if (background.autoStart ?? true) scheduler.start();
    tasks = scheduler;
  }
  const thumbnailService = thumbnails;
  const validators = thumbnailService && options.metadataStore.thumbnailSource
    ? new ThumbnailValidators(options.metadataStore.thumbnailSource.bind(options.metadataStore)) : undefined;
  if (validators) watcher.bus.on('change', (event) => {
    if (event === 'folders-changed' || event === 'covers-changed') validators.invalidate();
  });
  const translationStore = options.metadataStore.pageTranslation;
  const translationOptions = options.pageTranslation && {
    ...options.pageTranslation,
    onChange: (change: Parameters<NonNullable<PageTranslationOptions['onChange']>>[0]) => {
      watcher.bus.emit(PAGE_TRANSLATION_CHANGE_EVENT, change);
      options.pageTranslation?.onChange?.(change);
    },
  };
  const translation = ocr && translationStore && translationOptions
    ? createPageTranslationService(translationStore, ocr, translationOptions) : undefined;
  const botContentChanged = (book: import('../../common/protocol/book-bot/index.js').BookBotBook, kind: string) => {
    watcher.bus.emit('bot-content.changed', { ...book, kind });
    if (kind === 'tags') watcher.bus.emit('change', 'tags-changed');
    if (kind === 'favorite') watcher.bus.emit('change', 'favorites-changed');
  };
  const operations = ocr && options.bookBot ? createBookBotOperations(options.metadataStore, ocr, translation, async (clip) => {
    const prefix = '/api/bookmark-assets/';
    if (!clip.imageUrl.startsWith(prefix)) throw new Error('Invalid clip asset');
    const relative = decodeURIComponent(clip.imageUrl.slice(prefix.length));
    const locate = (root: string) => {
      const asset = path.resolve(root, relative);
      if (!asset.startsWith(root + path.sep)) throw new Error('Invalid clip asset');
      return asset;
    };
    try { return await fs.promises.readFile(locate(bookmarkAssetRoot)); }
    catch (error) {
      if (options.legacyBookmarkAssets === false || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return fs.promises.readFile(locate(legacyBookmarkAssetRoot));
    }
  }, botContentChanged, !!covers) : undefined;

  return {
    filesystem,
    watcher,
    fileOperations,
    readyForFileChange: pageEdits?.ready,
    tasks,
    registrationScans: ocr?.registrations,
    closePdfCache: async () => { await pdfCache?.close(); },
    routers: [
      ...(bookstoreLinks ? [{ path: BOOKSTORE_LINKS_PATH, router: bookstoreLinks.router }] : []),
      { path: '/api/folders', router: createFoldersRouter(
        filesystem, watcher.refresh, (folder) => options.metadataStore.listBooksByFolder(folder),
        () => options.metadataStore.listFolderBookCounts(),
        () => options.metadataStore.listFolderColors(),
        (folder, color) => options.metadataStore.updateFolderColor(folder, color),
        {
          commitUpload: watcher.commitUpload,
          mutateFiles: watcher.mutateFiles,
          purgeFile: (folder, filename) => options.metadataStore.purgeFile(folder, filename),
          purgeFolder: (folder) => options.metadataStore.purgeFolder(folder),
          relocateBook: options.metadataStore.relocateBook?.bind(options.metadataStore),
          relocateFolder: options.metadataStore.relocateFolder?.bind(options.metadataStore),
        },
        options.maxUploadBytes,
        (event) => watcher.bus.emit('change', event),
        thumbnailService,
        covers,
        fileOperations,
        options.metadataStore.listRecentBooks?.bind(options.metadataStore),
        pageEdits,
        pdfCache,
        options.memoryCache,
        options.pagePreview,
        options.handleUpload?.(filesystem),
        validators,
        catalog,
      ) },
      ...(covers ? [{ path: '/api/covers', router: createCoversRouter({
        filesystem,
        store: covers,
        fileOperations,
        stagingDir: options.backgroundTasks ? path.join(options.backgroundTasks.thumbnailRoot, 'covers-staging') : undefined,
        notifyChange: (event) => watcher.bus.emit('change', event),
        hasFile: async (folder, filename) => (await options.metadataStore.listBooksByFolder(folder)).some((book) => book.filename === filename),
      }) }] : []),
      ...(catalog && ocr ? [{ path: CALENDAR, router: createCalendarRouter(catalog, ocr) }] : []),
      ...(ocr ? [{ path: '/api/ocr', router: createOcrRouter(ocr, pageEdits) }] : []),
      ...(options.studyComic ? [{ path: STUDY_EDUCATION_PATH, router: createStudyEducationRouter(options.studyComic.education, options.studyComic.comicAiToken, options.studyComic.request, options.studyComic.resolveComicAiText) }] : []),
      ...(tasks && ocr && pageEdits && options.studyComic?.enableTagBatch && options.metadataStore.getBookOutline
        ? [{ path: STUDY_COMIC_PATH + '/batch', router: createStudyBatchRouter(options.studyComic,
          createComicSource(ocr, pageEdits, options.metadataStore.getBookOutline.bind(options.metadataStore)),
          ocr, options.metadataStore, tasks) }] : []),
      ...(ocr && pageEdits && options.studyComic && options.metadataStore.getBookOutline
        ? [{ path: STUDY_COMIC_PATH, router: createStudyComicRouter(options.studyComic,
          createComicSource(ocr, pageEdits, options.metadataStore.getBookOutline.bind(options.metadataStore))) }] : []),
      ...(ocr && options.pageSpeech ? [{ path: PAGE_SPEECH_PATH, router: createPageSpeechRouter(ocr, { ...options.pageSpeech, audioCache: speechAudio }, pageEdits) }] : []),
      ...(translation && translationStore && translationOptions && ocr ? [{ path: PAGE_TRANSLATION_PATH,
        router: createPageTranslationRouter(translationStore, ocr, translationOptions, pageEdits, translation) }] : []),
      ...(options.bookBot ? [{ path: BOOK_BOT_PATH, router: createBookBotRouter({
        searchWeb: searchDuckDuckGo,
        ...options.bookBot,
        onSessionChanged: (book) => watcher.bus.emit('bot-session.changed', book),
        pageEdits,
        library: {
          ocr,
          getClip: options.metadataStore.getBookmark?.bind(options.metadataStore),
          index: options.metadataStore.bookIndex,
          translation,
          operations,
          edits: createBookBotEdits(options.metadataStore, ocr, translation, botContentChanged, operations),
          lookupYes24: createYes24PublicBookLookup(),
          getPdfFile: async ({ folder, filename }) => {
            const file = filesystem.getFilePath(folder, filename);
            if (catalog) {
              const book = await catalog.book({ folder, filename });
              if (!book) throw Object.assign(new Error('File not found.'), { status: 404 });
              return { path: file, sizeBytes: book.sizeBytes };
            }
            const stat = await localPdfStat(filesystem.volume, file, filesystem.checkLocalPath);
            return { path: file, sizeBytes: Number(stat.size) };
          },
        },
        getCachedPageText: async ({ folder, filename }, page) =>
          (await ocr?.getCachedPage(folder, filename, page - 1).catch(() => null))?.text ?? null,
      }) }] : []),
      ...(tasks ? [{ path: '/api/tasks', router: createTasksRouter(tasks, async () => ({
        thumbnail: { lastPlan: thumbnailService?.lastPlan() ?? null },
        ...(ocr?.registrations && { registrationScan: ocr.registrations.current() ?? null }),
        ...(options.backgroundTasks?.embedding && { embedding: await options.backgroundTasks.embedding.status() }),
        ...(fileOperations && { libraryFileOperations: await fileOperations.status() }),
      })) }] : []),
      ...(options.backgroundTasks?.embedding ? [{ path: SEMANTIC_SEARCH_PATH, router: options.backgroundTasks.embedding.router() }] : []),
      ...createPdfitMetadataRouterMounts(pageEdits
        ? (req) => pageRevisionMetadata(options.metadataStore, pageEdits, req)
        : options.metadataStore, watcher.bus, options.suggestBookTags, undefined, ocr, options.autoTagConcurrency, catalog),
      { path: '/api/bookmark-assets', router: options.legacyBookmarkAssets === false
        ? express.Router().use(express.static(bookmarkAssetRoot))
        : express.Router().use(express.static(bookmarkAssetRoot)).use(express.static(legacyBookmarkAssetRoot)) },
    ],
  };
}
