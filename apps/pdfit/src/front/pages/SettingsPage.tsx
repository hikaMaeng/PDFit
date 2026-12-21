import { PdfitSettingsPage, StudyEducationSettings, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { accountText, RSC } from '../auth/resource';
import { activeSession } from '../auth/scope';
import AccountTab from './settings/AccountTab';
import McpTab from './settings/mcp/McpTab';
import { mcpText, RSC as Mcp } from './settings/mcp/resource';
import AIServersTab from './settings/AIServersTab';

export default function SettingsPage() {
  const { language } = usePdfitI18n();
  return <PdfitSettingsPage
    accountSettings={{ email: activeSession().email, label: accountText(language, RSC.ACCOUNT_SETTINGS_TAB), content: <AccountTab /> }}
    aiSettings={<AIServersTab />}
    mcpSettings={{ label: mcpText(language, Mcp.SETTINGS_MCP_TAB_TEXT), content: <McpTab /> }}
    educationSettings={<StudyEducationSettings />} />;
}
