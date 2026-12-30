import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Tab, Tabs, Typography } from '@mui/material';
import ExtensionOutlinedIcon from '@mui/icons-material/ExtensionOutlined';
import TuneIcon from '@mui/icons-material/Tune';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import PersonOutlineIcon from '@mui/icons-material/PersonOutline';
import VideocamOutlinedIcon from '@mui/icons-material/VideocamOutlined';
import SchoolOutlinedIcon from '@mui/icons-material/SchoolOutlined';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { educationKeys } from '../study-education/resource.js';
import { MediaInputsSettings } from './MediaInputsSettings.js';
import { RSC } from './resource.js';

interface PdfitSettingsPageProps {
  onSelectTab?: (tab: string) => void;
  accountSettings?: { email?: string; label: string; content: ReactNode };
  aiSettings?: ReactNode;
  policySettings?: { label: string; content: ReactNode };
  mcpSettings?: { label: string; content: ReactNode };
  educationSettings?: ReactNode;
}

export function PdfitSettingsPage({ onSelectTab, accountSettings, aiSettings, policySettings, mcpSettings, educationSettings }: PdfitSettingsPageProps) {
  const { t } = usePdfitI18n();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tabs = ['media', ...(aiSettings ? ['ai'] : []), ...(policySettings ? ['policy'] : []), ...(mcpSettings ? ['mcp'] : []), ...(educationSettings && (aiSettings || accountSettings) ? ['education'] : []),
    ...(accountSettings ? ['account'] : [])];
  const tab = requested && tabs.includes(requested) ? requested : accountSettings ? 'account' : aiSettings ? 'ai' : 'media';
  return <Box>
    <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 2, mb: 1 }}>
      <Typography variant="h5" fontWeight={700}>{t('settings')}</Typography>
      {accountSettings?.email && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {accountSettings.label} · <bdi>{accountSettings.email}</bdi>
      </Typography>}
    </Box>
    <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <Tabs variant="scrollable" scrollButtons="auto" value={tab} onChange={(_event, value: string) => {
        onSelectTab?.(value);
        setParams({ tab: value }, { replace: true });
      }} aria-label={t('settings')}>
        {accountSettings && <Tab value="account" id="settings-tab-account" aria-controls="settings-panel-account"
          icon={<PersonOutlineIcon fontSize="small" />} iconPosition="start" label={accountSettings.label} />}
        {aiSettings && <Tab value="ai" id="settings-tab-ai" aria-controls="settings-panel-ai"
          icon={<SmartToyIcon fontSize="small" />} iconPosition="start" label={t('aiServers')} />}
        {policySettings && <Tab value="policy" id="settings-tab-policy" aria-controls="settings-panel-policy"
          icon={<TuneIcon fontSize="small" />} iconPosition="start" label={policySettings.label} />}
        {mcpSettings && <Tab value="mcp" id="settings-tab-mcp" aria-controls="settings-panel-mcp"
          icon={<ExtensionOutlinedIcon fontSize="small" />} iconPosition="start" label={mcpSettings.label} />}
        {educationSettings && <Tab value="education" id="settings-tab-education" aria-controls="settings-panel-education"
          icon={<SchoolOutlinedIcon fontSize="small" />} iconPosition="start" label={t(educationKeys.tab)} />}
        <Tab value="media" id="settings-tab-media" aria-controls="settings-panel-media"
          icon={<VideocamOutlinedIcon fontSize="small" />} iconPosition="start" label={t(RSC.SETTINGS_MEDIA_INPUTS_TEXT)} />
      </Tabs>
    </Box>
    {accountSettings && <Box role="tabpanel" hidden={tab !== 'account'} id="settings-panel-account" aria-labelledby="settings-tab-account" sx={{ pt: 3 }}>
      {tab === 'account' && accountSettings.content}
    </Box>}
    {aiSettings && <Box role="tabpanel" hidden={tab !== 'ai'} id="settings-panel-ai" aria-labelledby="settings-tab-ai" sx={{ pt: 3 }}>
      {tab === 'ai' && aiSettings}
    </Box>}
    {policySettings && <Box role="tabpanel" hidden={tab !== 'policy'} id="settings-panel-policy" aria-labelledby="settings-tab-policy" sx={{ pt: 3 }}>
      {tab === 'policy' && policySettings.content}
    </Box>}
    {mcpSettings && <Box role="tabpanel" hidden={tab !== 'mcp'} id="settings-panel-mcp" aria-labelledby="settings-tab-mcp" sx={{ pt: 3 }}>
      {tab === 'mcp' && mcpSettings.content}
    </Box>}
    {educationSettings && <Box role="tabpanel" hidden={tab !== 'education'} id="settings-panel-education" aria-labelledby="settings-tab-education" sx={{ pt: 3 }}>
      {tab === 'education' && educationSettings}
    </Box>}
    <Box role="tabpanel" hidden={tab !== 'media'} id="settings-panel-media" aria-labelledby="settings-tab-media" sx={{ pt: 3 }}>
      {tab === 'media' && <MediaInputsSettings />}
    </Box>
  </Box>;
}
