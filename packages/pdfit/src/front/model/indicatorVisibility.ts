import { Emitter } from './Emitter.js';

/** One open book. The API serializes writes to this preference separately from page saves. */
export class IndicatorVisibility extends Emitter {
  private confirmed: boolean;
  private change = 0;
  failed = false;

  constructor(public visible = true, private readonly save?: (visible: boolean) => Promise<void>) {
    super();
    this.confirmed = visible;
  }

  toggle = async () => {
    const change = ++this.change;
    const visible = !this.visible;
    this.visible = visible;
    this.failed = false;
    this.emit();
    try {
      await this.save?.(visible);
      this.confirmed = visible;
    } catch {
      if (this.change !== change) return;
      this.visible = this.confirmed;
      this.failed = true;
      this.emit();
    }
  };
}
