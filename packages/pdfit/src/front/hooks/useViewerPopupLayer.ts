import { cloneElement, type CSSProperties, type ReactElement, useId, useLayoutEffect, useSyncExternalStore } from 'react';
import { ViewerPopupStack } from '../model/viewerPopupStack.js';

const stack = new ViewerPopupStack();

export function useViewerPopupIdentity(open: boolean) {
  const id = useId();
  useLayoutEffect(() => {
    if (!open) return;
    stack.bringToFront(id);
    return () => stack.remove(id);
  }, [id, open]);

  return { layerId: id, bringToFront: () => stack.bringToFront(id) };
}

function useLayerIndex(id: string) {
  return useSyncExternalStore(stack.subscribe, () => stack.zIndex(id), () => 0);
}

// The palette also positions a separate popper relative to its layer.
export function useViewerPopupLayer(open: boolean) {
  const { layerId, bringToFront } = useViewerPopupIdentity(open);
  return { zIndex: useLayerIndex(layerId), bringToFront };
}

// Only this surface subscribes to stacking changes. Keep the existing children,
// key and ref when projecting a new stacking order onto a Paper or Box.
export function ViewerPopupLayer({ id, children }: {
  id: string;
  children: ReactElement<{ style?: CSSProperties }>;
}) {
  const zIndex = useLayerIndex(id);
  return cloneElement(children, { style: { ...children.props.style, zIndex } });
}
