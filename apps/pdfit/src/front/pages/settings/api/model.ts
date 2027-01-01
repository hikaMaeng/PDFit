import { isIssuedToken, isTokenInfo, LIBRARY_API, TOKEN_PATH,
  type ApiTokenInfo, type IssueToken, type IssuedToken } from '@pdfit/pdfit/common/protocol/library-api';
import { SettingsModel } from '../aiModelSettingsModel';

export class ApiSettings extends SettingsModel {
  tokens?: ApiTokenInfo[];
  issued?: IssuedToken;
  removing?: ApiTokenInfo;
  busy = false;
  failed = false;
  copied = false;
  verified = false;

  private async run(operation: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.failed = false;
    this.emit();
    try { await operation(); }
    catch { this.failed = true; }
    finally { this.busy = false; this.emit(); }
  }

  load() {
    return this.run(async () => {
      const response = await fetch(TOKEN_PATH, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data: unknown = await response.json();
      if (!Array.isArray(data) || !data.every(isTokenInfo)) throw new Error();
      this.tokens = data;
    });
  }

  issue(name: string) {
    return this.run(async () => {
      const response = await fetch(TOKEN_PATH, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name } satisfies IssueToken),
      });
      if (!response.ok) throw new Error();
      const issued: unknown = await response.json();
      if (!isIssuedToken(issued)) throw new Error();
      this.tokens?.unshift(issued.info);
      this.issued = issued;
      this.verified = this.copied = false;
    });
  }

  copy() {
    return this.run(async () => {
      if (!this.issued) return;
      await navigator.clipboard.writeText(this.issued.token);
      this.copied = true;
    });
  }

  verify() {
    return this.run(async () => {
      if (!this.issued) return;
      this.verified = false;
      const response = await fetch(LIBRARY_API + '/folders', {
        credentials: 'omit', cache: 'no-store', headers: { Authorization: 'Bearer ' + this.issued.token },
      });
      if (!response.ok || !Array.isArray(await response.json())) throw new Error();
      this.verified = true;
    });
  }

  dismiss() {
    if (this.busy) return;
    this.issued = undefined;
    this.failed = false;
    this.emit();
  }

  confirm(token?: ApiTokenInfo) {
    if (this.busy) return;
    this.removing = token;
    this.emit();
  }

  revoke() {
    return this.run(async () => {
      const id = this.removing?.id;
      this.removing = undefined;
      if (!id) return;
      const response = await fetch(TOKEN_PATH + '/' + id, { method: 'DELETE' });
      if (!response.ok) throw new Error();
      this.tokens = this.tokens?.filter(item => item.id !== id);
      if (this.issued?.info.id === id) this.issued = undefined;
    });
  }
}
