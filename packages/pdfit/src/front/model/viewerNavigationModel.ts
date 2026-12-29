export class ViewerNavigationModel {
  private requestedPage: number | null = null;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  getRequestedPage = () => this.requestedPage;
  getSnapshot = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  requestPage = (page: number | null | undefined) => {
    if (page == null) return;
    this.requestedPage = page;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  };
}
