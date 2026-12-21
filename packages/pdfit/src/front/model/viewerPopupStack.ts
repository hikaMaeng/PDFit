import { Emitter } from './page-translation/Emitter.js';

export class ViewerPopupStack extends Emitter {
  private readonly order: string[] = [];

  zIndex(id: string) {
    // Above viewer chrome, below modal dialogs. Leave room for the palette's popper.
    return 40 + 2 * this.order.indexOf(id);
  }

  bringToFront(id: string) {
    if (this.order.at(-1) === id) return;
    const index = this.order.indexOf(id);
    if (index !== -1) this.order.splice(index, 1);
    this.order.push(id);
    this.emit();
  }

  remove(id: string) {
    const index = this.order.indexOf(id);
    if (index === -1) return;
    this.order.splice(index, 1);
    this.emit();
  }
}
