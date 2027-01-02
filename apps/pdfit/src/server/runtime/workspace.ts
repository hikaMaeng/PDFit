import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { readerPool } from './readerTiming.js';
import { DEFAULT_FREE_DRIVE_BRIDGE_ORIGIN, FREE_DRIVE_PATH } from '@pdfit/pdfit/common/protocol/free-drive';
import { aiModelTimeoutMs, chatPreferences, DEFAULT_TTS_VOICE } from '@pdfit/pdfit/common/protocol/ai-model';
import {
  createViewerAiRouter, viewerAiSignal, createLibraryCommentsRouter, createPdfitCommonRouterAssembly, createPdfitFreeDriveRouter, createTagSuggestionProviderFromEnvironment,
  EmbeddingClient, EmbeddingService, EmbeddingStore, WorkspaceMemoryCache, type TaskScheduler,
  manageSessionContext, type SessionContextInput, withInferencePolicy, AI_MODEL_PRIORITY, chatCompletionsUrl, streamAiChatCompletion, searchPublicWeb,
} from '@pdfit/pdfit/server';
import { createBot2Router } from '@pdfit/bot2/server';
import { createLibrarianRouter, type LibrarianRouterOptions } from '@pdfit/librarian/server';
import { createLibrarianCatalog } from '../services/librarianCatalog.js';
import { relayReference, viewerModelHeaders } from '../services/viewerModelHeaders.js';
import { createBot2Media } from '../services/bot2Media.js';
import { PostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { createMcpRouter } from '../routes/mcp.js';
import { createMcpSettings } from '../services/mcpSettings.js';
import { createSettingsRouter } from '../routes/settings.js';
import { fetchAiModel } from '../services/aiModelFetch.js';
import { PostgresSettingsStore } from '../services/settingsStore.js';
import { accountDeletion } from '../accounts/deletion.js';
import type { AccountScope } from '../accounts/index.js';
import { BOOK_SHARING_PATH } from '@pdfit/pdfit/common/protocol/book-sharing';
import { createBookShareRouter } from '../book-sharing/router.js';
import { createInboxCopies } from '../book-sharing/copies.js';
import { createSharedBookUpload } from '../book-sharing/upload.js';
import type { BookShareStore } from '../book-sharing/store.js';

function parseAiUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function allowedMcpOrigins(): Set<string> {
  const origins = new Set<string>();
  for (const setting of (process.env.PDFIT_AI_ALLOWED_ORIGINS ?? '').split(',')) {
    const url = parseAiUrl(setting.trim());
    if (url && url.pathname === '/' && !url.search && !url.hash) origins.add(url.origin);
  }
  return origins;
}


const routingHeader = /^(?:host|forwarded|x-forwarded-.*|x-original-url|x-rewrite-url|proxy-.*|connection|upgrade|transfer-encoding|content-length)$/i;

export async function createAccountWorkspace(
  scope: AccountScope,
  booksRootName: string,
  maximumUpload: number,
  scheduler: ReturnType<TaskScheduler['forAccount']>,
  installationOwner: boolean,
  sharing?: { store: BookShareStore; root: string },
) {
  const booksRoot = scope.booksRoot;
  const memoryCache = new WorkspaceMemoryCache();
  const bookmarkRoot = path.join(scope.assetsRoot, 'bookmarks');
  const pool = scope.pool;
  const metadataStore = new PostgresMetadataStore(readerPool(pool), bookmarkRoot, {
    personal: path.join(scope.accountRoot, 'stickers'),
    cache: path.resolve(scope.accountRoot, '../../sticker-cache'),
    source: path.resolve(scope.accountRoot, '../../public-stickers'),
  });
  const settings = new PostgresSettingsStore(pool);
  await settings.loadConcurrency();
  const embeddings = new EmbeddingStore(pool, { hideUnavailableBooks: true });
  // AI server addresses are unrestricted: each account calls whatever it saved in its own database.
  const modelRequest = withInferencePolicy((input, init) => {
    if (installationOwner) return fetchAiModel(input, { ...init, redirect: 'error' });
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    for (const name of [...headers.keys()]) if (routingHeader.test(name)) headers.delete(name);
    return fetchAiModel(input, { ...init, headers, redirect: 'error' });
  }, () => settings.inferencePolicy());
  const mcpOrigins = allowedMcpOrigins();
  const mcp = createMcpSettings(pool, address => {
    const url = parseAiUrl(address);
    return installationOwner || (!!url && mcpOrigins.has(url.origin));
  }, modelRequest);
  const embedding = new EmbeddingService(embeddings, choice => settings.embeddingEndpoint(choice), new EmbeddingClient(modelRequest));
  const resolveChat = async () => {
    const server = await settings.resolveLlm();
    return server?.models.llm ? {
      baseUrl: server.url, model: server.models.llm, headers: server.headers,
      requestQueue: server.requestQueue, contextTokens: server.botContextTokens, preferences: server.candidate,
      timeoutMs: server.timeoutMs,
    } : null;
  };
  const resolveSpeech = async () => {
    const endpoint = await settings.resolveMedia('tts');
    if (!endpoint) return null;
    const { server, model, headers, requestQueue, timeoutMs } = endpoint;
    return { baseUrl: server.url, model: model.name, voice: model.voice || DEFAULT_TTS_VOICE, headers, requestQueue,
      timeoutMs, cacheKey: server.id + ':' + model.id };
  };
  const resolveVision = async () => {
    const endpoint = await settings.resolveMedia('ocr');
    if (!endpoint) return null;
    const { server, model, headers, requestQueue, timeoutMs } = endpoint;
    return { baseUrl: server.url, model: model.name, headers, requestQueue, timeoutMs, temperature: model.temperature, firstTextTimeoutMs: null };
  };
  const suggestBookTags = createTagSuggestionProviderFromEnvironment(installationOwner ? process.env : {}, fetch, {
    requestAi: modelRequest,
    memoryCache,
    useEnvironmentClassifier: async () => !(await settings.defaultModels()).llmExplicit,
    environmentRequestQueue: settings.queues.llm,
    environmentTimeoutMs: async () => aiModelTimeoutMs((await settings.defaultModels()).timeoutMinutes.llm),
    resolveAiServer: async () => {
      const model = await resolveChat();
      return model ? { ...model, reasoningEffort: 'low' } : null;
    },
  });
  const assembly = createPdfitCommonRouterAssembly({
    handleUpload: sharing ? filesystem => createSharedBookUpload(scope, filesystem, metadataStore, sharing.store) : undefined,
    metadataStore, readerCatalog: metadataStore.readerCatalog, booksRoot, booksRootName, maxUploadBytes: maximumUpload,
    bookmarkAssetRoot: bookmarkRoot, legacyBookmarkAssets: false, watcherEnabled: false, strictLocalPaths: true,
    generatedRoot: path.dirname(scope.assetsRoot), suggestBookTags, memoryCache,
    autoTagConcurrency: () => settings.queues.llm.limit,
    backgroundTasks: {
      scheduler, autoStart: false, thumbnailRoot: path.join(scope.assetsRoot, 'thumbnails'),
      resolveVisionServer: resolveVision, requestVision: modelRequest, embedding,
    },
    pageTranslation: { resolveModel: resolveChat, request: modelRequest },
    pageSpeech: { resolveModel: resolveChat, resolveNarration: () => settings.resolveNarration(), resolveSpeech, request: modelRequest },
    robo: {
      store: metadataStore.bookBot, resolveModel: resolveChat, request: modelRequest,
      // Bot keeps the reader's questions. `bot2` is assigned below, before any request arrives.
      readerActivity: (book, limit) => bot2.readerActivity(book, limit),
    },
  });
  const unsupportedUsage = new Set<string>();
  // Both bots call the account's default model the same way; each keeps its own conversation state.
  const botComplete = async (...args: Parameters<LibrarianRouterOptions['complete']>) => {
    const [messages, tools, signal, progress, routing, stream, viewerSessionId, question] = args;
    const model = await resolveChat();
    if (!model) throw new Error('Select a default LLM in PDFit AI settings');
    const started = Date.now();
    let queueMs: number | undefined;
    let firstTokenMs: number | undefined;
    let backend: string | undefined;
    let usage: { promptTokens?: number; cachedTokens?: number; completionTokens?: number } = {};
    const firstToken = () => {
      if (firstTokenMs !== undefined) return;
      firstTokenMs = Date.now() - started;
      progress?.('generating');
    };
    const key = `${model.baseUrl}\n${model.model}`;
    const endpointKey = createHash('sha256').update(key).digest('hex');
    const headers = viewerSessionId ? viewerModelHeaders(model.headers ?? {}, viewerSessionId, endpointKey) : { ...model.headers };
    const configuredSession = Object.keys(headers).some(name => /^(x-apibond-session-id|x-session-id)$/i.test(name));
    let relaySession = !configuredSession && routing?.endpointKey === endpointKey ? routing.relaySession : undefined;
    if (relaySession) headers['x-apibond-session-id'] = relaySession;
    const affinity = configuredSession || !!relaySession;
    const invoke = (includeUsage: boolean) => streamAiChatCompletion(chatCompletionsUrl(model.baseUrl), {
      model: model.model, messages, temperature: 0.2, ...chatPreferences(model.preferences),
      ...(includeUsage && { stream_options: { include_usage: true } }),
      ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    }, { context: { kind: 'chat', question }, signal, queueSignal: signal, headers, request: modelRequest,
      requestQueue: model.requestQueue, timeoutMs: model.timeoutMs, priority: AI_MODEL_PRIORITY.interactive,
      onStarted: () => { queueMs = Date.now() - started; progress?.('generating', 'waiting'); },
      onPromptProgress: percent => { if (firstTokenMs === undefined) progress?.('generating', percent); },
      onQueued: () => progress?.('queued'), onHttpStatus: (_status, value) => { backend = value; },
      onRelaySession: value => { if (!configuredSession) relaySession = value; },
      onDelta: text => { firstToken(); stream?.(text); }, onReasoningDelta: firstToken, onToolCallDelta: firstToken,
      onTokenUsage: value => { usage = { ...usage, ...value }; } });
    let completion;
    try { completion = await invoke(!unsupportedUsage.has(key)); }
    catch (error) {
      if (unsupportedUsage.has(key) || !error || typeof error !== 'object' || !('code' in error) || error.code !== 'STREAM_USAGE_UNSUPPORTED') throw error;
      unsupportedUsage.add(key);
      completion = await invoke(false);
    }
    return { ...completion, ...(relaySession && { routing: { endpointKey, relaySession } }),
      metrics: { ...usage, model: model.model, queueMs, firstTokenMs, backend, affinity,
        ...(viewerSessionId && { relayRef: relayReference(headers, relaySession) }) } };
  };
  // Reuse the same budget and calibration key through the input / completion pair.
  // The actual requests still go through the account's current inference policy.
  const budgets = new WeakMap<AbortSignal, { model: string; systemPrompt: string }>();
  const manageContext = async (...args: SessionContextInput) => {
    const [, , , signal, phase] = args;
    let budget = budgets.get(signal);
    if (!budget || phase === 'input') {
      const [model, policy] = await Promise.all([resolveChat(), settings.inferencePolicy()]);
      budget = { model: model?.model ?? '', systemPrompt: policy.systemPrompt ?? '' };
      budgets.set(signal, budget);
    }
    return manageSessionContext(...args, {
      ...budget,
      async summarize(instructions, data, signal) {
        const result = await botComplete([{ role: 'system', content: instructions }, { role: 'user', content: data }],
          [], signal, undefined, undefined, undefined, 'compact-' + randomUUID(), data);
        if (result.toolCalls.length) throw new Error('Unexpected summary tool call');
        return result.content;
      },
    });
  };
  const botServices = {
    manageContext,
    ...createBot2Media(settings, modelRequest),
    searchBook: (book: { folder: string; filename: string; driveFileId?: string }, query: string, signal: AbortSignal) => embedding.searchBook(book, query, undefined, signal),
    searchLibrary: (query: string, signal: AbortSignal) => embedding.searchLibraryOcr(query, undefined, signal),
    searchWeb: (query: string, signal: AbortSignal) => searchPublicWeb(query, signal),
    resolveExternalTools: mcp.botTools,
    contextTokens: async () => (await resolveChat())?.contextTokens ?? undefined,
  };
  const bot2 = createBot2Router({ pool, viewerSignal: viewerAiSignal, complete: botComplete, readSavedPages: assembly.readSavedPages, ...botServices });
  const librarian = createLibrarianRouter({ pool, complete: botComplete, ...botServices,
    catalog: createLibrarianCatalog(pool, () => metadataStore.listTagFolders()) });
  const router = Router();
  router.use(createViewerAiRouter());
  router.use('/api/library-comments', createLibraryCommentsRouter(pool));
  router.use('/api/bot2', bot2.router);
  router.use('/api/librarian', librarian.router);
  if (sharing) {
    const copies = createInboxCopies(scope, assembly, metadataStore, sharing.store, sharing.root);
    router.use((_req, _res, next) => {
      void copies.check().then(() => next(), next);
    });
    const file = '/api/folders/:folder/files/:filename';
    router.delete(file, (req, res, next) => {
      void copies.dismissFile(req.params.folder, req.params.filename).then(handled => {
        if (handled) res.json({ ok: true });
        else next();
      }, next);
    });
    router.get([file, file + '/page-edit'], (req, _res, next) => {
      // Resolve old copy timestamps before the viewer obtains its revision. The normal
      // reader still enforces that revision and handles missing or offline files.
      void copies.prepareRead(req.params.folder, req.params.filename).then(() => next(), () => {
        console.warn('[book sharing] Could not check the copy timestamp. Will retry on the next read.');
        next();
      });
    });
    router.use(BOOK_SHARING_PATH, createBookShareRouter(scope, assembly.filesystem, sharing.store, sharing.root, copies));
  }
  for (const mount of assembly.routers) router.use(mount.path, mount.router);
  router.use('/api/settings/mcp', createMcpRouter(mcp));
  router.use('/api/settings', createSettingsRouter(
    settings, embedding, modelRequest,
  ));
  router.use(FREE_DRIVE_PATH, await createPdfitFreeDriveRouter(
    pool, process.env.PDFIT_FREE_DRIVE_BRIDGE_ORIGIN || DEFAULT_FREE_DRIVE_BRIDGE_ORIGIN, fetch, false, memoryCache,
    { scheduler, root: path.join(scope.accountRoot, 'drive-thumbnails') },
    metadataStore,
  ));
  assembly.registrationScans?.wake();
  const hasActiveWork = () => {
    if (bot2.hasActiveRuns() || librarian.hasActiveRuns()) return true;
    // An idle workspace is not closed in the middle of a reflection.
    if (assembly.roboReflection?.active()) return true;
    return !!assembly.registrationScans?.active();
  };
  const deletion = accountDeletion<{ accountId: string }>();
  deletion.register('bot', async () => { bot2.stop(); return {}; });
  deletion.register('librarian', async () => { librarian.stop(); return {}; });
  deletion.register('ocr', async () => { assembly.stopScans(); return {}; });
  return { router, deletion, assembly, metadataStore, scheduler, scope, booksRoot, memoryCache, hasActiveWork };
}
