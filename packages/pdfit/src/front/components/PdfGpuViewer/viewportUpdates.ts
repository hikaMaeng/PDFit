import type { PdfGpuViewerController, PdfGpuViewerState } from '@pdfgpu/core';
import { useMemo, useSyncExternalStore } from 'react';

/** Select a stable snapshot so changes to other controller fields never render this consumer. */
export function useViewerSnapshot<T extends object>(
  controller: PdfGpuViewerController | null,
  empty: T,
  select: (state: PdfGpuViewerState) => T,
): T {
  const store = useMemo(() => {
    let previousState: PdfGpuViewerState | undefined;
    let snapshot = empty;
    return {
      subscribe: (listener: () => void) => controller?.subscribe(listener) ?? (() => {}),
      getSnapshot: () => {
        const current = controller?.getState();
        if (!current || current === previousState) return snapshot;
        previousState = current;
        const next = select(current);
        const unchanged = (Object.keys(next) as Array<keyof T>).every((key) => {
          const before = snapshot[key];
          const after = next[key];
          return Object.is(before, after) || (Array.isArray(before) && Array.isArray(after)
            && before.length === after.length && before.every((item, index) => Object.is(item, after[index])));
        });
        if (!unchanged) snapshot = next;
        return snapshot;
      },
    };
  }, [controller, empty, select]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function useViewportVersion(controller: PdfGpuViewerController, enabled: boolean) {
  const store = useMemo(() => {
    let version = 0;
    return {
      subscribe: (listener: () => void) => !enabled ? () => {} : controller.subscribeViewport(() => {
        version += 1;
        listener();
      }),
      getSnapshot: () => version,
    };
  }, [controller, enabled]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
