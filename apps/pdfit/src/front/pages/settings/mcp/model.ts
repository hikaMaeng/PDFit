import { SettingsModel } from '../aiModelSettingsModel';
import { RSC } from './resource';

export type McpService = {
  id: string; revision: string; name: string; url: string; enabled: boolean; hasToken: boolean;
  selected: string[]; tools: { name: string; description: string }[];
};

const path = '/api/settings/mcp';
type Dialog = { kind: 'edit'; service?: McpService } | { kind: 'delete'; service: McpService };

export async function readMcpServices(): Promise<McpService[]> {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error();
  return response.json();
}

class McpSettings extends SettingsModel {
  services: McpService[] | null = null;
  busy = false;
  dialog?: Dialog;
  error?: RSC;
  open(dialog?: Dialog) {
    if (this.busy) return;
    this.error = undefined;
    this.dialog = dialog;
    this.emit();
  }

  async load(read = readMcpServices) {
    if (this.busy) return;
    this.busy = true;
    this.dialog = undefined;
    this.services = null;
    this.error = undefined;
    this.emit();
    try {
      this.services = await read();
    } catch { this.error = RSC.SETTINGS_MCP_FAILED_ALERT; }
    finally { this.busy = false; this.emit(); }
  }

  async change(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', service?: McpService, fields?: object) {
    if (this.busy || !this.services) return;
    this.busy = true;
    this.error = undefined;
    this.emit();
    try {
      const response = await fetch(path + (service ? '/' + service.id : ''), {
        method, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, revision: service?.revision }),
      });
      if (response.status === 409) {
        this.dialog = undefined;
        this.busy = false;
        await this.load();
        this.error = RSC.SETTINGS_MCP_CHANGED_ALERT;
        return;
      }
      if (!response.ok) {
        this.error = response.status === 403 ? RSC.SETTINGS_MCP_DENIED_ALERT : RSC.SETTINGS_MCP_FAILED_ALERT;
        return;
      }
      const updated: McpService | null = await response.json();
      if (service) {
        const index = this.services.findIndex(item => item.id === service.id);
        if (index >= 0) this.services.splice(index, 1, ...(updated ? [updated] : []));
      }
      else if (updated) this.services.unshift(updated);
      this.dialog = undefined;
    } catch { this.error = RSC.SETTINGS_MCP_FAILED_ALERT; }
    finally { this.busy = false; this.emit(); }
  }
}

export const mcp = new McpSettings();
