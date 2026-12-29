// Local, opt-in diagnostics for a real toolbar click. Only timings and the
// operation name are shown. Never persist the document URL or response body.
type Kind = 'ocr' | 'index' | 'outline';
type Run = { number: number; click: number; dispatch: number; url?: string; start?: number; received?: number; decoded?: number };
const now = () => performance.now();
const round = (ms: number) => Math.round(ms * 100) / 100;

export function readerTiming() {
  let serial = 0;
  const runs = new Map<Kind, Run>();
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
    const kind = test === 'page-ocr-open' ? 'ocr' : test === 'viewer-index-open' ? 'index' : test === 'viewer-outline-open' ? 'outline' : null;
    if (!kind) return;
    const run: Run = { number: ++serial, click: e.timeStamp, dispatch: now() };
    runs.set(kind, run);
    const id = 'pdfit-' + run.number;
    // Observe from the click so a result already in memory counts even without a request.
    const observation = new MutationObserver(() => {
      if (stopped || runs.get(kind) !== run) return;
      const dialog = document.querySelector('[data-testid="viewer-' + kind + '-open"]')?.getAttribute('aria-controls');
      const result = kind === 'ocr'
        ? document.querySelector('[data-testid="page-ocr-text"],[data-testid="page-ocr-empty"]')
        : kind === 'outline' ? dialog && document.getElementById(dialog)?.querySelector('[data-testid="pdf-outline-list"],[data-testid="pdf-outline-deleted"]')
        : dialog && document.getElementById(dialog)?.querySelector('[data-index-loaded="true"]');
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
        const { start, received, decoded } = run;
        const resource = run.url && start ? (performance.getEntriesByName(run.url, 'resource') as PerformanceResourceTiming[])
          .filter(r => r.startTime >= start - 1).at(-1) : undefined;
        const server = Object.fromEntries((resource?.serverTiming ?? []).map(item => [item.name, item.duration]));
        const points = { dispatch: run.dispatch, fetch: start, nativeFetch: resource?.startTime, request: resource?.requestStart,
          first: resource?.responseStart, end: resource?.responseEnd, headers: received, json: decoded,
          dom, frame, paint };
        const offsets = Object.fromEntries(Object.entries(points).map(([k, v]) => [k, v ? round(v - run.click) : null]));
        output.textContent = 'PDFitTiming ' + JSON.stringify({ kind, n: run.number, click: Math.round(performance.timeOrigin + run.click),
          hidden: document.hidden, beforeResponse: !decoded || dom < decoded, ...offsets, server });
        if (!output.isConnected) document.body.append(output);
      };
      pending.set(id, time => { paint = time; pending.delete(id); publish(); });
      requestAnimationFrame(() => requestAnimationFrame(() => { frame = now(); publish(); }));
    });
    observers.add(observation);
    observation.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    window.setTimeout(() => { observation.disconnect(); observers.delete(observation); pending.delete(id); }, 5000);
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
      const kind = path === '/api/ocr/page' ? 'ocr' : path.startsWith('/api/book-index/') ? 'index'
        : /^\/api\/outlines\/[^/]+\/[^/]+\/?$/.test(path) ? 'outline' : null;
      if (!kind) return;
      const run = runs.get(kind);
      if (!run || run.url || now() - run.click > 5000) return;
      run.url = request.url;
      headers.set('X-Pdfit-Measure', '1');
      run.start = now();
      return (response: Response) => {
        if (response.status !== 200 || stopped) return;
        run.received = now();
        const json = response.json.bind(response);
        response.json = async () => {
          const data = await json();
          run.decoded = now();
          return data;
        };
      };
    },
  };
}
