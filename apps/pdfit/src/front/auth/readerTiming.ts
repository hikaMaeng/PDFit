// Local, opt-in diagnostics for a real toolbar click. Only timings and the
// operation name are shown. Never persist the document URL or response body.
type Kind = 'ocr' | 'index';
const now = () => performance.now();
const round = (ms: number) => Math.round(ms * 100) / 100;

export function readerTiming() {
  let serial = 0;
  const runs = new Map<Kind, { number: number; click: number; dispatch: number; started?: boolean }>();
  const output = document.createElement('output');
  output.style.cssText = 'position:fixed;bottom:0;left:0;z-index:2147483647;background:#111;color:#fff;font:12px monospace;pointer-events:none;overflow-wrap:anywhere;max-width:100vw';
  const pending = new Map<string, (time: number) => void>();
  const observers = new Set<MutationObserver>();
  const elements = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      const e = entry as PerformanceEntry & { identifier: string; renderTime: number };
      if (e.renderTime) pending.get(e.identifier)?.(e.renderTime);
    }
  });
  if (PerformanceObserver.supportedEntryTypes.includes('element')) elements.observe({ type: 'element' });
  function click(e: MouseEvent) {
    const button = e.target instanceof Element && e.target.closest('button[data-testid]');
    if (!button || button.getAttribute('aria-expanded') === 'true') return;
    const test = button.getAttribute('data-testid');
    const kind = test === 'page-ocr-open' ? 'ocr' : test === 'viewer-index-open' ? 'index' : null;
    if (kind) runs.set(kind, { number: ++serial, click: e.timeStamp, dispatch: now() });
  }
  window.addEventListener('click', click, true);
  let stopped = false;
  return {
    stop() {
      stopped = true;
      window.removeEventListener('click', click, true);
      elements.disconnect();
      observers.forEach(o => o.disconnect());
      pending.clear();
      output.remove();
    },
    begin(request: Request, headers: Headers) {
      if (request.method !== 'GET') return;
      const path = new URL(request.url).pathname;
      const kind = path === '/api/ocr/page' ? 'ocr' : path.startsWith('/api/book-index/') ? 'index' : null;
      if (!kind) return;
      const run = runs.get(kind);
      if (!run || run.started || now() - run.click > 5000) return;
      run.started = true;
      headers.set('X-Pdfit-Measure', '1');
      const start = now();
      const id = 'pdfit-' + run.number;
      return (response: Response) => {
        if (response.status !== 200 || stopped) return;
        const received = now();
        const json = response.json.bind(response);
        response.json = async () => {
          const data = await json();
          const decoded = now();
          const observation = new MutationObserver(() => {
            if (stopped || runs.get(kind) !== run) return;
            const dialog = document.querySelector('[data-testid="viewer-index-open"]')?.getAttribute('aria-controls');
            const result = kind === 'ocr'
              ? document.querySelector('[data-testid="page-ocr-text"],[data-testid="page-ocr-empty"]')
              : dialog && document.getElementById(dialog)?.querySelector('[aria-busy="false"]');
            if (!result) return;
            const tree = document.createTreeWalker(result, NodeFilter.SHOW_TEXT);
            let text = tree.nextNode();
            while (text && !text.textContent?.trim()) text = tree.nextNode();
            if (!text?.parentElement) return;
            const dom = now();
            observation.disconnect();
            observers.delete(observation);
            text.parentElement.setAttribute('elementtiming', id);
            let paint = 0;
            let frame = 0;
            const publish = () => {
              if (!frame || stopped || serial !== run.number) return;
              const resource = (performance.getEntriesByName(request.url, 'resource') as PerformanceResourceTiming[])
                .filter(r => r.startTime >= start - 1).at(-1);
              const server = Object.fromEntries((resource?.serverTiming ?? []).map(item => [item.name, item.duration]));
              const points = { dispatch: run.dispatch, fetch: start, request: resource?.requestStart,
                first: resource?.responseStart, end: resource?.responseEnd, headers: received, json: decoded,
                dom, frame, paint };
              const offsets = Object.fromEntries(Object.entries(points).map(([k, v]) => [k, v ? round(v - run.click) : null]));
              output.textContent = 'PDFitTiming ' + JSON.stringify({ kind, n: run.number, click: Math.round(performance.timeOrigin + run.click),
                hidden: document.hidden, ...offsets, server });
              if (!output.isConnected) document.body.append(output);
            };
            pending.set(id, time => { paint = time; pending.delete(id); publish(); });
            requestAnimationFrame(() => requestAnimationFrame(() => { frame = now(); publish(); }));
          });
          observers.add(observation);
          observation.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
          window.setTimeout(() => { observation.disconnect(); observers.delete(observation); pending.delete(id); }, 5000);
          return data;
        };
      };
    },
  };
}
