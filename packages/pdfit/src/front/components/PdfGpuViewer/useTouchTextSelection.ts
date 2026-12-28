import { useLayoutEffect, useState, type RefObject } from 'react';
import { activePdfTextSelection, selectedPdfText } from '../../viewer/text-selection/selectionDom.js';
import { bindTouchSelection } from '../../viewer/text-selection/touchSelection.js';

export function useTouchTextSelection(rootRef: RefObject<HTMLDivElement>, viewport: HTMLElement, enabled: boolean) {
  const [showCopy, setShowCopy] = useState(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const unbind = bindTouchSelection(root, viewport, () => setShowCopy(true));
    const syncCopy = () => {
      if (activePdfTextSelection()?.layer !== root) setShowCopy(false);
    };
    document.addEventListener('selectionchange', syncCopy);
    return () => {
      unbind();
      document.removeEventListener('selectionchange', syncCopy);
      setShowCopy(false);
    };
  }, [enabled, rootRef, viewport]);

  const copy = async () => {
    const root = rootRef.current;
    if (!root) return;
    const text = selectedPdfText(root);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      document.execCommand('copy');
    }
  };

  return { showCopy: enabled && showCopy, copy };
}
