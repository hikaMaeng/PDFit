import React, { useMemo, useSyncExternalStore } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import type { PdfitServiceExtension } from '../../shared/runtime.js';
import { PdfitFrontProvider } from '../../shared/runtime.js';
import { createPdfitBaseTheme } from '../../shared/theme.js';
import { pdfitAppearancePreferenceModel } from '../../../front/model/appearancePreference.js';
import PdfitServiceAppRoutes from '../../service/common/App.js';
import { PDFIT_LANGUAGES, pdfitLanguagePreferenceModel, type PdfitLanguage } from '../../../front/model/languagePreference.js';
import { configurePdfitMetadataCache, refreshPdfitMetadataCache } from '../../../front/cache/metadataCache.js';
import { configureMetadataOutbox } from '../../../front/cache/metadataOutbox.js';
import { ensureCredentialFreeBase } from '../../../front/api/credentialFreeBase.js';

export { gestureBindings } from '../../../front/model/media-inputs/gestureBindings.js';
export { accountScopedResourceUrl, configurePdfitBrowserAccount } from '../../../front/model/browserAccount.js';
export { enableFreeDriveTags } from '../../../front/api/tags.js';
export type { PdfitServiceExtension, PdfitSidebarItem } from '../../shared/runtime.js';
export type { PdfitLanguage } from '../../../front/model/languagePreference.js';
export { DismissibleAlert } from '../../../front/components/DismissibleAlert.js';
export { StudyEducationSettings } from '../../../front/components/study-education/StudyEducationSettings.js';
export { educationKeys } from '../../../front/components/study-education/resource.js';
export { usePdfitI18n, useTranslatedDisplayText } from '../../../front/i18n/usePdfitI18n.js';
export { PdfitSettingsPage } from '../../../front/components/media-inputs/PdfitSettingsPage.js';
export { default as SidebarFolderSection } from '../../../front/layout/SidebarFolderSection.js';
export const LibrarySelectionPage = React.lazy(() => import('../../../front/pages/TagPage.js'));
export { default as LibraryBookCollection } from '../../../front/components/LibraryBookCollection.js';
export { default as LibraryBookItem } from '../../../front/components/LibraryBookItem.js';
export { default as PdfListHeader } from '../../../front/components/PdfListHeader.js';
export { LibraryFolderTitle, LibraryViewToggle, type LibraryView } from '../../../front/components/LibraryFolderControls.js';

export function createPdfitServiceApp(extension: PdfitServiceExtension = {}) {
  ensureCredentialFreeBase();
  const defaultLanguagePreference = {
    model: pdfitLanguagePreferenceModel,
    labels: () => Object.fromEntries(PDFIT_LANGUAGES.map((language) => [language, language.toUpperCase()])) as Record<PdfitLanguage, string>,
    selectorLabel: () => 'Language',
    menuLabel: () => 'Language selection',
  };
  const config = {
    appName: extension.appName ?? 'PDFit',
    appVersion: extension.appVersion ?? '0.0.0',
    extraRoutes: extension.extraRoutes ?? [],
    extraSidebarItems: extension.extraSidebarItems ?? [],
    extraSidebarFooter: extension.extraSidebarFooter,
    extraFolderSections: extension.extraFolderSections,
    navigationGuard: extension.navigationGuard,
    aiAutoTagAccess: extension.aiAutoTagAccess,
    onAiTagRemoved: extension.onAiTagRemoved,
    bookMetadataEnabled: extension.bookMetadataEnabled,
    serverThumbnails: extension.serverThumbnails,
    contentSearch: extension.contentSearch,
    recentBooks: extension.recentBooks,
    beforeFolders: extension.beforeFolders,
    loadBookGrants: extension.loadBookGrants,
    ShareDialog: extension.ShareDialog,
    bookResearchAccess: extension.bookResearchAccess,
    languagePreference: extension.languagePreference ?? defaultLanguagePreference,
    displayTranslation: extension.displayTranslation,
    themeOptions: extension.themeOptions,
    metadataCache: extension.metadataCache,
  };

  configurePdfitMetadataCache(config.metadataCache);
  configureMetadataOutbox(config.metadataCache ? { scope: config.metadataCache.scope, onFlushed: refreshPdfitMetadataCache } : undefined);

  return function PdfitServiceApp() {
    const appearanceVersion = useSyncExternalStore(pdfitAppearancePreferenceModel.subscribe, pdfitAppearancePreferenceModel.getVersion, pdfitAppearancePreferenceModel.getVersion);
    const theme = useMemo(() => createTheme(createPdfitBaseTheme(pdfitAppearancePreferenceModel.mode), config.themeOptions ?? {}), [appearanceVersion]);
    return (
      <React.StrictMode>
        <PdfitFrontProvider value={config}>
          <ThemeProvider theme={theme}>
            <CssBaseline />
            <BrowserRouter>
              <PdfitServiceAppRoutes />
            </BrowserRouter>
          </ThemeProvider>
        </PdfitFrontProvider>
      </React.StrictMode>
    );
  };
}
