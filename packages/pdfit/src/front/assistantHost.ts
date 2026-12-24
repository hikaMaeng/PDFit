import { createBrowserUuid } from './browserUuid.js';
import { parseCommentBook } from '../common/protocol/book-comments/index.js';
import { publishBookContentChange, type BookContentChangeKind } from './model/bookContentEvents.js';
import { applyLocalCover } from './api/covers.js';
import { pdfitAppearancePreferenceModel } from './model/appearancePreference.js';
import { PDFIT_LANGUAGES, pdfitLanguagePreferenceModel, type PdfitLanguage } from './model/languagePreference.js';
import { libraryViewPreference } from './model/libraryViewPreference.js';
import { mediaInputSettings } from './model/media-inputs/settings.js';
import { gestureBindings } from './model/media-inputs/gestureBindings.js';
import { freeDriveViewerHref, driveIdPattern, uuidPattern } from '../common/protocol/free-drive/index.js';
import { accountScopedResourceUrl } from './model/browserAccount.js';

export interface AssistantContext {
  tabId: string;
  surface: 'viewer' | 'library';
  book?: { folder: string; filename: string; driveFileId?: string };
  page?: number;
  pageCount?: number;
  revision?: string;
  selection?: string;
  viewer?: Record<string, unknown>;
  outline?: unknown;
  location?: string;
}

export interface AssistantHost {
  snapshot(): AssistantContext | Promise<AssistantContext>;
  execute(action: string, args: Record<string, unknown>): Promise<unknown>;
}

export type AssistantSurface = AssistantContext['surface'];
export interface AssistantPanelControls {
  open(args: Record<string, unknown>): boolean | Promise<boolean>;
  state(): unknown;
  close?(): unknown | Promise<unknown>;
  refresh?(): unknown | Promise<unknown>;
}
export type AssistantPanelRegistrar = (panel: string, controls: AssistantPanelControls) => () => void;

let documentTabId: string | undefined;
export function assistantTabId() {
  return documentTabId ??= createBrowserUuid();
}

const contentKinds = new Set<string>(['outline', 'index', 'comments', 'page-ocr', 'clip-ocr', 'clip-memo', 'annotation', 'speech']);
export function invalidateAssistantContent(args: Record<string, unknown>) {
  const book = parseCommentBook(args.book);
  if (!book || typeof args.kind !== 'string' || !contentKinds.has(args.kind)) throw new Error('Invalid content change.');
  publishBookContentChange(book, args.kind as BookContentChangeKind);
  return { updated: true };
}

export async function uploadAssistantCover(args: Record<string, unknown>) {
  const { folder, filename, driveFileId, imageBase64, mimeType, title } = args;
  if (typeof folder !== 'string' || typeof filename !== 'string' || driveFileId || typeof imageBase64 !== 'string' ||
    typeof mimeType !== 'string' || !/^image\/(png|jpeg|webp)$/.test(mimeType)) throw new Error('A local book and reader image are required.');
  const file = new File([Uint8Array.from(atob(imageBase64), char => char.charCodeAt(0))], 'cover-image', { type: mimeType });
  const version = await applyLocalCover(folder, filename, file, 'upload', typeof title === 'string' ? title : filename);
  window.dispatchEvent(new Event('folders-changed'));
  return { saved: true, version };
}

export function openAssistantDriveBook(args: Record<string, unknown>) {
  const { mountId, fileId, filename, folderName, folderId } = args;
  if (typeof mountId !== 'string' || !uuidPattern.test(mountId) || typeof fileId !== 'string' || !driveIdPattern.test(fileId) ||
      typeof filename !== 'string' || !filename || folderId !== undefined && (typeof folderId !== 'string' || !driveIdPattern.test(folderId))) throw new Error('Invalid Drive book reference.');
  const path = accountScopedResourceUrl(freeDriveViewerHref({ mountId, fileId, folderId: typeof folderId === 'string' ? folderId : undefined, favorite: false, clipCount: 0 },
    typeof folderName === 'string' ? folderName : 'Google Drive', filename, args.clips === true));
  const opened = window.open(path, '_blank');
  if (!opened) throw new Error('The Drive reader tab could not be opened.');
  opened.opener = null;
  return { requested: filename, mountId, fileId };
}


export async function runAssistantPreferenceAction(action: string, args: Record<string, unknown>) {
  if (action === 'library.preferences') {
    if (args.language !== undefined && (typeof args.language !== 'string' || !PDFIT_LANGUAGES.includes(args.language as PdfitLanguage))) throw new Error('The requested interface language is unavailable.');
    if (args.theme === 'dark' || args.theme === 'light') pdfitAppearancePreferenceModel.setMode(args.theme);
    if (typeof args.language === 'string' && PDFIT_LANGUAGES.includes(args.language as PdfitLanguage)) pdfitLanguagePreferenceModel.setLanguage(args.language as PdfitLanguage);
    if (args.view === 'list' || args.view === 'covers') libraryViewPreference.select(args.view);
    return { theme: pdfitAppearancePreferenceModel.mode, language: pdfitLanguagePreferenceModel.language, view: libraryViewPreference.view };
  }
  if (action === 'host.gesture_refresh') {
    await gestureBindings.connectAccount();
    return { loaded: !gestureBindings.saveFailed, rules: gestureBindings.rules };
  }
  if (action === 'settings.media' && (args.kind === 'camera' || args.kind === 'microphone')) {
    const model = mediaInputSettings[args.kind];
    if (model.status === 'checking') throw new Error('The device is already being verified.');
    if (args.operation === 'list') await model.refresh();
    else if (args.operation === 'select' || args.operation === 'verify') {
      if (typeof args.deviceId === 'string') {
        await model.refresh();
        if (args.deviceId && !model.devices.some(item => item.deviceId === args.deviceId)) throw new Error('The requested media device was not found.');
        model.select(args.deviceId);
      }
      if (args.operation === 'verify') await model.verify();
    } else throw new Error('Unknown media operation.');
    return { input: model.input, selected: model.deviceId, status: args.operation === 'verify' && model.status !== 'ready' ? 'failed' : model.status ?? 'not-verified',
      verificationStatus: model.status,
      devices: model.devices.map(device => ({ id: device.deviceId, label: device.label })) };
  }
  throw new Error('Unknown PDFit preference action.');
}
