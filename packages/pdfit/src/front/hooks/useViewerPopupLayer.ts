import { useId, useLayoutEffect, useSyncExternalStore } from 'react';
import { ViewerPopupStack } from '../model/viewerPopupStack.js';

const stack = new ViewerPopupStack();

export function useViewerPopupLayer(open: boolean) {
  const id = useId();
  useLayoutEffect(() => {
    if (!open) return;
    stack.bringToFront(id);
    return () => stack.remove(id);
  }, [id, open]);

  const zIndex = useSyncExternalStore(stack.subscribe, () => stack.zIndex(id), () => 0);
  return { zIndex, bringToFront: () => stack.bringToFront(id) };
}
