import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Tab, Tabs, Typography } from '@mui/material';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import VideocamOutlinedIcon from '@mui/icons-material/VideocamOutlined';
import SchoolOutlinedIcon from '@mui/icons-material/SchoolOutlined';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { educationKeys } from '../study-education/resource.js';
import { MediaInputsSettings } from './MediaInputsSettings.js';
import { RSC } from './resource.js';

export function PdfitSettingsPage({ aiSettings, educationSettings }: { aiSettings?: ReactNode; educationSettings?: ReactNode }) {
  const { t } = usePdfitI18n();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = requested === 'media' || !aiSettings ? 'media' : requested === 'education' && educationSettings ? 'education' : 'ai';
  return <Box>
    <Typography variant="h5" fontWeight={700} gutterBottom>{t('settings')}</Typography>
    <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <Tabs value={tab} onChange={(_event, value: string) => setParams({ tab: value }, { replace: true })} aria-label={t('settings')}>
        {aiSettings && <Tab value="ai" id="settings-tab-ai" aria-controls="settings-panel-ai"
          icon={<SmartToyIcon fontSize="small" />} iconPosition="start" label={t('aiServers')} />}
        {educationSettings && <Tab value="education" id="settings-tab-education" aria-controls="settings-panel-education"
          icon={<SchoolOutlinedIcon fontSize="small" />} iconPosition="start" label={t(educationKeys.tab)} />}
        <Tab value="media" id="settings-tab-media" aria-controls="settings-panel-media"
          icon={<VideocamOutlinedIcon fontSize="small" />} iconPosition="start" label={t(RSC.SETTINGS_MEDIA_INPUTS_TEXT)} />
      </Tabs>
    </Box>
    {aiSettings && <Box role="tabpanel" hidden={tab !== 'ai'} id="settings-panel-ai" aria-labelledby="settings-tab-ai" sx={{ pt: 3 }}>
      {tab === 'ai' && aiSettings}
    </Box>}
    {educationSettings && <Box role="tabpanel" hidden={tab !== 'education'} id="settings-panel-education" aria-labelledby="settings-tab-education" sx={{ pt: 3 }}>
      {tab === 'education' && educationSettings}
    </Box>}
    <Box role="tabpanel" hidden={tab !== 'media'} id="settings-panel-media" aria-labelledby="settings-tab-media" sx={{ pt: 3 }}>
      {tab === 'media' && <MediaInputsSettings />}
    </Box>
  </Box>;
}
