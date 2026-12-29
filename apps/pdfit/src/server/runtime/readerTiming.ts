import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import type { Pool } from 'pg';

type Trace = { start: number; session?: number; workspace?: number; queries: number[] };
const traces = new AsyncLocalStorage<Trace>();

export function readerMark(stage: 'session' | 'workspace') {
  const trace = traces.getStore();
  if (trace) trace[stage] = performance.now();
}

// Keep SQL, book identifiers and account data out of diagnostics. Only
// authenticated, explicitly measured reads receive the timing header.
export const traceReader: RequestHandler = (req, res, next) => {
  if (req.method !== 'GET' || req.get('X-Pdfit-Measure') !== '1' ||
      !/^\/api\/(ocr\/page\/?$|book-index\/|outlines\/[^/]+\/[^/]+\/?$)/.test(req.path)) return next();
  const trace: Trace = { start: performance.now(), queries: [] };
  const write = res.writeHead.bind(res);
  res.writeHead = ((status: number, ...args: unknown[]) => {
    const { start, session, workspace, queries } = trace;
    if (status === 200 && session !== undefined && workspace !== undefined) {
      const end = performance.now();
      const values = { app: end - start, auth: session - start, scope: workspace - session,
        route: end - workspace, pg: queries.reduce((a, b) => a + b, 0),
        ...Object.fromEntries(queries.map((ms, i) => ['q' + (i + 1), ms])) };
      res.setHeader('Server-Timing', Object.entries(values).map(([k, ms]) => k + ';dur=' + ms.toFixed(2)).join(', '));
    }
    return Reflect.apply(write, res, [status, ...args]);
  }) as typeof res.writeHead;
  traces.run(trace, next);
};

// Trace only metadata pool calls in the current async request. The measured
// interval includes waiting for a connection and returning the decoded rows.
export function readerPool(pool: Pool): Pool {
  const query = new Proxy(pool.query, {
    apply(target, _receiver, args) {
      const trace = traces.getStore();
      if (!trace) return Reflect.apply(target, pool, args);
      const start = performance.now();
      const result = Reflect.apply(target, pool, args);
      if (result instanceof Promise) {
        return result.finally(() => trace.queries.push(performance.now() - start));
      }
      return result;
    },
  });
  return new Proxy(pool, {
    get(target, key) {
      if (key === 'query') return query;
      const prop = Reflect.get(target, key);
      return typeof prop === 'function' ? prop.bind(target) : prop;
    },
  });
}
