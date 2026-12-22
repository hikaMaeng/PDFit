import type { Pool, PoolClient } from 'pg';

// A notification is a wake-up hint. After a gap, read the durable batch again.
export function listenForOwnerBatch(pool: Pool, wake: () => void, delayMs = 5_000) {
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  let release: (() => void) | undefined;
  let interrupted = false;

  function retry() {
    if (closed || timer) return;
    if (!interrupted) console.warn('[study-batch] Command notifications interrupted. Retrying.');
    interrupted = true;
    timer = setTimeout(() => { timer = undefined; void connect(); }, delayMs);
    timer.unref();
  }

  async function connect() {
    let listener: PoolClient;
    try { listener = await pool.connect(); }
    catch { retry(); return; }
    if (closed) { listener.release(); return; }
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      release = undefined;
      listener.release(true);
      retry();
    };
    release = dispose;
    listener.on('error', dispose);
    listener.once('end', dispose);
    listener.on('notification', message => {
      if (!disposed && message.channel === 'pdfit_owner_batch') wake();
    });
    try { await listener.query('LISTEN pdfit_owner_batch'); }
    catch { dispose(); return; }
    if (!disposed && interrupted) {
      interrupted = false;
      wake();
    }
  }

  void connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    release?.();
  };
}
