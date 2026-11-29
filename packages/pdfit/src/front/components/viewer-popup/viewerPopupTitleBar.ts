import type { KeyboardEvent, PointerEvent } from 'react';

export const viewerPopupTitleBarSx = {
  cursor: 'grab',
  touchAction: 'none',
  userSelect: 'none',
  '&:active': { cursor: 'grabbing' },
} as const;

type TitleBarHandlers = {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
};

function isTitleBarTarget(currentTarget: HTMLElement, target: EventTarget | null) {
  if (!(target instanceof Element) || !currentTarget.contains(target)) return false;
  const control = target.closest('button, a[href], input, textarea, select, label, [role="button"], [contenteditable], [tabindex]');
  return !control || control === currentTarget || !currentTarget.contains(control);
}

export function viewerPopupTitleBarProps<Handlers extends TitleBarHandlers>(handlers: Handlers, title?: string) {
  return {
    ...handlers,
    'data-viewer-popup-title-bar': true,
    'aria-keyshortcuts': 'ArrowUp ArrowDown ArrowLeft ArrowRight',
    tabIndex: 0,
    title,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      const bar = event.currentTarget;
      if (!isTitleBarTarget(bar, event.target)) return;
      handlers.onPointerDown(event);
      if (event.pointerType === 'touch' && event.isPrimary && bar.hasPointerCapture(event.pointerId)) {
        // Cancel the browser's touch gesture for the drag while leaving button taps native.
        const cancelGesture = (touch: TouchEvent) => {
          if (touch.cancelable && isTitleBarTarget(bar, touch.target)) touch.preventDefault();
        };
        bar.addEventListener('touchstart', cancelGesture, { once: true, passive: false });
        requestAnimationFrame(() => bar.removeEventListener('touchstart', cancelGesture));
      }
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.target === event.currentTarget) handlers.onKeyDown(event);
    },
  };
}
