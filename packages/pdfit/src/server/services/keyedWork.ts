// Scope one instance to a resource owner. Unrelated keys proceed independently.
// Do not hold a pool connection while queued or while waiting on a provider.
export class KeyedWork {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prior = this.tails.get(key) ?? Promise.resolve();
    const next = prior.then(() => work(), () => work());
    this.tails.set(key, next);
    return next.finally(() => {
      if (this.tails.get(key) === next) this.tails.delete(key);
    });
  }
}
