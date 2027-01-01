import { PdfitSettingsPage, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { accountText, RSC } from '../auth/resource';
import { activeSession } from '../auth/scope';
import AccountTab from './settings/AccountTab';
import ApiTab from './settings/api/ApiTab';
import { apiText, RSC as Api } from './settings/api/resource';
import McpTab from './settings/mcp/McpTab';
import { mcpText, RSC as Mcp } from './settings/mcp/resource';
import PolicyTab from './settings/policy/PolicyTab';
import { policyText } from './settings/policy/resource';
import AIServersTab from './settings/AIServersTab';
import { useMemo } from 'react';
import { entryRead } from './settings/entryReads';
import { listAiServers, readDefaultAiModels } from '../api/settings';
import { readMcpServices } from './settings/mcp/model';

export default function SettingsPage() {
  const { language } = usePdfitI18n();
  const reads = useMemo(() => ({
    servers: entryRead(listAiServers), defaults: entryRead(readDefaultAiModels), mcp: entryRead(readMcpServices),
  }), []);
  return <PdfitSettingsPage onSelectTab={tab => {
    reads.servers.select(tab === 'ai');
    reads.defaults.select(tab === 'ai');
    reads.mcp.select(tab === 'mcp');
  }}
    accountSettings={{ email: activeSession().email, label: accountText(language, RSC.ACCOUNT_SETTINGS_TAB), content: <AccountTab /> }}
    apiSettings={{ label: apiText(language, Api.SETTINGS_API_TAB_TEXT), content: <ApiTab /> }}
    aiSettings={<AIServersTab serversOnEntry={reads.servers.take} defaultsOnEntry={reads.defaults.take} />}
    policySettings={{ label: policyText(language, 'tab'), content: <PolicyTab /> }}
    mcpSettings={{ label: mcpText(language, Mcp.SETTINGS_MCP_TAB_TEXT), content: <McpTab onEntry={reads.mcp.take} /> }} />;
}
