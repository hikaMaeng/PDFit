/** Shared by the trigger and popup of one document. No changes propagate to the reader. */
export class ViewerPanel {
  private readonly listeners = new Set<() => void>();
  private visible = false;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly isOpen = () => this.visible;
  readonly open = () => this.set(true);
  readonly close = () => this.set(false);

  private set(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.listeners.forEach(listener => listener());
  }
}
