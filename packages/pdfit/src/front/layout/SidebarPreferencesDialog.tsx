import { PopupDialog } from '../components/viewer-popup/Popup.js';
import {
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import type { PdfitI18n } from '../i18n/usePdfitI18n.js';
import type { PdfitColorMode } from '../model/appearancePreference.js';
import type { PdfitLanguage } from '../model/languagePreference.js';
import { RSC } from './resource.js';

interface SidebarPreferencesDialogProps {
  open: boolean;
  onClose: () => void;
  t: PdfitI18n['t'];
  colorMode: PdfitColorMode;
  onColorModeChange: (value: PdfitColorMode) => void;
  language?: {
    value: PdfitLanguage;
    labels: Readonly<Record<PdfitLanguage, string>>;
    onChange: (value: PdfitLanguage) => void;
  };
}

export default function SidebarPreferencesDialog({
  open,
  onClose,
  t,
  colorMode,
  onColorModeChange,
  language,
}: SidebarPreferencesDialogProps) {
  return (
    <PopupDialog open={open} onClose={onClose} maxWidth="xs" fullWidth aria-labelledby="pdfit-preferences-title" data-testid="preferences-dialog">
      <DialogTitle id="pdfit-preferences-title">{t(RSC.SETTINGS)}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        {language && (
          <FormControl fullWidth size="small" sx={{ mt: 1 }}>
            <InputLabel id="pdfit-preferences-language-label">{t(RSC.LANGUAGE)}</InputLabel>
            <Select<PdfitLanguage>
              data-testid="preferences-language"
              labelId="pdfit-preferences-language-label"
              label={t(RSC.LANGUAGE)}
              value={language.value}
              onChange={(event) => language.onChange(event.target.value as PdfitLanguage)}
            >
              {Object.entries(language.labels).map(([option, label]) => (
                <MenuItem key={option} value={option}>{label}</MenuItem>
              ))}
            </Select>
          </FormControl>
        )}
        <ToggleButtonGroup
          data-testid="preferences-color-mode"
          exclusive
          fullWidth
          value={colorMode}
          onChange={(_, value: PdfitColorMode | null) => { if (value) onColorModeChange(value); }}
          aria-label={`${t(RSC.DARK_MODE)} / ${t(RSC.LIGHT_MODE)}`}
        >
          <ToggleButton value="dark" sx={{ gap: 1 }}><DarkModeOutlinedIcon fontSize="small" />{t(RSC.DARK_MODE)}</ToggleButton>
          <ToggleButton value="light" sx={{ gap: 1 }}><LightModeOutlinedIcon fontSize="small" />{t(RSC.LIGHT_MODE)}</ToggleButton>
        </ToggleButtonGroup>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>{t(RSC.CLOSE)}</Button></DialogActions>
    </PopupDialog>
  );
}
