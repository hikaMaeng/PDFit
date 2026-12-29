import { createBrowserUuid } from '../browserUuid.js';
import { ROBO_REACTIONS, VIEWER_AI_CLOSE, VIEWER_AI_HEADER, viewerAiRequest } from '../../common/protocol/viewerAi.js';

// Each window renders one reader at a time. A restored document gets a new ID.
function session() {
  return { id: createBrowserUuid(), controller: new AbortController(), used: false };
}
let current: ReturnType<typeof session> | undefined;

export function scopeViewerAi(method: string, path: string, headers: Headers) {
  if (!current || !viewerAiRequest(method, path)) return;
  current.used = true;
  headers.set(VIEWER_AI_HEADER, current.id);
  // Store the last reader reactions even during teardown. They must not start another model call.
  return path === ROBO_REACTIONS ? undefined : current.controller.signal;
}

export function mountViewerAi(stop?: () => void) {
  let viewer = current = session();
  const close = () => {
    if (viewer.controller.signal.aborted) return;
    viewer.controller.abort();
    stop?.();
    if (viewer.used) {
      void fetch(VIEWER_AI_CLOSE, { method: 'POST', keepalive: true, headers: { [VIEWER_AI_HEADER]: viewer.id } })
        .catch(() => undefined);
    }
  };
  const restore = () => {
    if (viewer.controller.signal.aborted && current === viewer) viewer = current = session();
  };
  window.addEventListener('pagehide', close);
  window.addEventListener('pageshow', restore);
  return () => {
    window.removeEventListener('pagehide', close);
    window.removeEventListener('pageshow', restore);
    close();
    if (current === viewer) current = undefined;
  };
}
