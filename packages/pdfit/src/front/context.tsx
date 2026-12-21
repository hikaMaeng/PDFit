import { createContext, useContext } from 'react';
import type { ComponentType, ReactNode } from 'react';
import type { SxProps, Theme, ThemeOptions } from '@mui/material/styles';
import type { PdfitLanguage, PdfitLanguagePreferenceModel } from './model/languagePreference.js';
import type { PdfitMetadataCacheOptions } from './cache/metadataCache.js';
import type { BookGrant, ShareSource } from '../common/protocol/book-sharing/index.js';

export interface PdfitSidebarItem {
  label: string;
  localizedLabels?: Partial<Record<PdfitLanguage, string>>;
  icon: ReactNode;
  path: string;
  placement?: 'header' | 'primary' | 'footer';
}

export interface PdfitFrontExtension {
  appName?: string;
  appVersion?: string;
  extraRoutes?: Array<{ path: string; element: ReactNode }>;
  extraSidebarItems?: PdfitSidebarItem[];
  extraSidebarFooter?: ReactNode;
  extraFolderSections?: (closeSidebar: () => void, folderSx: SxProps<Theme>, subfolderSx: SxProps<Theme>) => ReactNode;
  navigationGuard?: (path: string) => string;
  /** Whether the current account owns the paid AI metadata feature. */
  aiAutoTagAccess?: () => boolean;
  /** 실제 제거된 AI 태그 문서 자리를 반환한 뒤 사용량을 갱신한다. */
  onAiTagRemoved?: (removal: { folder?: string; filename?: string; driveFileId?: string | null; tag?: string }) => Promise<void>;
  /** Enables account-scoped book research and manual metadata editing. */
  bookMetadataEnabled?: boolean;
  /** Covers come from the server's thumbnail task (local or hosted) instead of a browser-side render. */
  serverThumbnails?: boolean;
  /** The library exposes indexed outline, OCR, and clip text searches. */
  contentSearch?: boolean;
  /** The library exposes a recent registrations collection. */
  recentBooks?: boolean;
  beforeFolders?: (closeSidebar: () => void, folderSx: SxProps<Theme>) => ReactNode;
  loadBookGrants?: (folder: string, filename: string, signal: AbortSignal) => Promise<BookGrant[]>;
  ShareDialog?: ComponentType<{ source: ShareSource; grants?: BookGrant[]; onClose: () => void }>;
  /** Whether the current account can use the server-managed AI book research feature. */
  bookResearchAccess?: () => boolean;
  themeOptions?: ThemeOptions;
  languagePreference?: {
    model: Pick<PdfitLanguagePreferenceModel, 'subscribe' | 'getVersion' | 'language' | 'setLanguage'>;
    labels: (language: PdfitLanguage) => Record<PdfitLanguage, string>;
    selectorLabel: (language: PdfitLanguage) => string;
    menuLabel: (language: PdfitLanguage) => string;
  };
  displayTranslation?: {
    translate: (texts: string[], language: PdfitLanguage) => Promise<string[]>;
  };
  metadataCache?: PdfitMetadataCacheOptions;
}

export interface PdfitFrontRuntimeConfig {
  appName: string;
  appVersion: string;
  extraRoutes: Array<{ path: string; element: ReactNode }>;
  extraSidebarItems: PdfitSidebarItem[];
  extraSidebarFooter?: ReactNode;
  extraFolderSections?: PdfitFrontExtension['extraFolderSections'];
  navigationGuard?: (path: string) => string;
  aiAutoTagAccess?: PdfitFrontExtension['aiAutoTagAccess'];
  onAiTagRemoved?: PdfitFrontExtension['onAiTagRemoved'];
  bookMetadataEnabled?: boolean;
  serverThumbnails?: boolean;
  contentSearch?: PdfitFrontExtension['contentSearch'];
  recentBooks?: PdfitFrontExtension['recentBooks'];
  beforeFolders?: PdfitFrontExtension['beforeFolders'];
  loadBookGrants?: PdfitFrontExtension['loadBookGrants'];
  ShareDialog?: PdfitFrontExtension['ShareDialog'];
  bookBotEnabled?: boolean;
  pageTranslationEnabled?: boolean;
  studyComicEnabled?: boolean;
  bookResearchAccess?: PdfitFrontExtension['bookResearchAccess'];
  themeOptions?: ThemeOptions;
  languagePreference?: PdfitFrontExtension['languagePreference'];
  displayTranslation?: PdfitFrontExtension['displayTranslation'];
  metadataCache?: PdfitMetadataCacheOptions;
}

const PdfitFrontContext = createContext<PdfitFrontRuntimeConfig>({
  appName: 'PDFit',
  appVersion: '0.0.0',
  extraRoutes: [],
  extraSidebarItems: [],
});

export function PdfitFrontProvider(props: {
  value: PdfitFrontRuntimeConfig;
  children: ReactNode;
}) {
  return <PdfitFrontContext.Provider value={props.value}>{props.children}</PdfitFrontContext.Provider>;
}

export function usePdfitFrontConfig(): PdfitFrontRuntimeConfig {
  return useContext(PdfitFrontContext);
}
