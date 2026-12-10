import { AuthRequestError } from './api';

class Changes {
  private readonly listeners = new Set<() => void>();
  private version = 0;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getVersion = () => this.version;

  protected emit() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
}

export class AccountAction extends Changes {
  pending = false;
  error = '';
  changed = false;

  clear(): void {
    this.error = '';
    this.changed = false;
    this.emit();
  }

  async run(action: () => Promise<void>, changed = false): Promise<void> {
    if (this.pending) return;
    this.pending = true;
    this.error = '';
    this.changed = false;
    this.emit();
    try {
      await action();
      this.changed = changed;
    } catch (error) {
      this.error = error instanceof AuthRequestError ? error.code : 'AUTH_UNAVAILABLE';
    } finally {
      this.pending = false;
      this.emit();
    }
  }
}

class EntryAction extends AccountAction {
  mode: 'sign-in' | 'sign-up' = 'sign-in';

  readonly toggleMode = (): void => {
    if (this.pending) return;
    this.mode = this.mode === 'sign-in' ? 'sign-up' : 'sign-in';
    this.clear();
  };
}

export const entryAction = new EntryAction();
export const accountAction = new AccountAction();
