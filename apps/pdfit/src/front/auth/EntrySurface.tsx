import { useMemo, useSyncExternalStore } from 'react';
import { Box, CssBaseline, MenuItem, TextField, ThemeProvider, createTheme } from '@mui/material';
import { BrowserRouter } from 'react-router-dom';
import { createPdfitBaseTheme } from '@pdfit/pdfit/client/shared';
import { PDFIT_LANGUAGES, PDFIT_LANGUAGE_LABELS, pdfitLanguagePreferenceModel, type PdfitLanguage } from '@pdfit/pdfit/front/model/languagePreference';
import { HomeIntroduction } from '@pdfit/pdfit/front/pages/home/Introduction';
import AuthenticationCard from './AuthenticationCard';
import { accountText, RSC } from './resource';

export default function EntrySurface() {
  const preferences = pdfitLanguagePreferenceModel;
  useSyncExternalStore(preferences.subscribe, preferences.getVersion, preferences.getVersion);
  const language = preferences.language;
  const theme = useMemo(() => createTheme(createPdfitBaseTheme('light'), { direction: language === 'ar' ? 'rtl' : 'ltr' }), [language]);
  return <ThemeProvider theme={theme}>
    <CssBaseline />
    <Box component="main" sx={{ px: { xs: 2, md: 4 }, pt: { xs: 2, md: 4 } }}>
      <BrowserRouter>
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', maxWidth: 1380, mx: 'auto', mb: 2 }}>
          <TextField select label={accountText(language, RSC.ACCOUNT_ENTRY_LANGUAGE)} value={language} size="small"
            onChange={(event) => preferences.setLanguage(event.target.value as PdfitLanguage)} sx={{ minWidth: 140 }}>
            {PDFIT_LANGUAGES.map((code) => <MenuItem key={code} value={code}>{PDFIT_LANGUAGE_LABELS[code]}</MenuItem>)}
          </TextField>
        </Box>
        <HomeIntroduction hasLocalAi hasDrive recentBooks accountPanel={<AuthenticationCard language={language} />} />
      </BrowserRouter>
    </Box>
  </ThemeProvider>;
}
