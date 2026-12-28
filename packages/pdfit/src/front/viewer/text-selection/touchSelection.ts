import { activePdfTextSelection, pdfTextCaretAt } from './selectionDom.js';

const PRESS_MS = 650;
const MOVE_LIMIT = 10;

type Press = { pointerId: number; x: number; y: number; timer: number; selected: boolean };

/** A pending press never claims scrolling. Only a completed hold can extend a range. */
export function bindTouchSelection(root: HTMLElement, viewport: HTMLElement, onSelect: () => void) {
  let press: Press | null = null;

  function cancel() {
    if (!press) return;
    window.clearTimeout(press.timer);
    press = null;
    delete root.dataset.touchPending;
  }

  function down(event: PointerEvent) {
    cancel();
    if (event.pointerType !== 'touch' || !event.isPrimary || !(event.target instanceof Element)) return;
    const run = event.target.closest('[data-pdf-text-run]');
    const node = run?.firstChild;
    if (!node?.textContent || !root.contains(node)) return;
    const { pointerId, clientX: x, clientY: y } = event;
    root.dataset.touchPending = '';
    const timer = window.setTimeout(() => {
      if (!press || !root.contains(node) || activePdfTextSelection()?.layer === root) return cancel();
      delete root.dataset.touchPending;
      const selection = window.getSelection();
      if (!selection) return cancel();
      const caret = pdfTextCaretAt(x, y);
      const offset = caret?.node === node ? caret.offset : 0;
      const words = [...(node.textContent ?? '').matchAll(/\S+/gu)];
      const word = words.find(({ index, 0: value }) => offset <= index + value.length) ?? words.at(-1);
      if (!word) return cancel();
      selection.setBaseAndExtent(node, word.index, node, word.index + word[0].length);
      press.selected = true;
      onSelect();
    }, PRESS_MS);
    press = { pointerId, x, y, timer, selected: false };
  }

  function move(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointerId) return;
    if (!press.selected) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > MOVE_LIMIT) cancel();
      return;
    }
    const caret = pdfTextCaretAt(event.clientX, event.clientY);
    const active = activePdfTextSelection();
    if (active?.layer === root && caret?.layer === root) active.selection.extend(caret.node, caret.offset);
  }

  function finish(event: PointerEvent) {
    if (event.pointerId === press?.pointerId) cancel();
  }

  function touchMove(event: TouchEvent) {
    if (event.touches.length !== 1) return cancel();
    if (press?.selected && event.cancelable) event.preventDefault();
  }

  function contextMenu(event: MouseEvent) {
    if (press) event.preventDefault();
  }

  // Watch the document for a second finger outside the text and for releases
  // after a page is recycled. Keep the blocking listener local to the text.
  const listeners = new AbortController();
  const options = { signal: listeners.signal, capture: true };
  document.addEventListener('pointerdown', down, options);
  document.addEventListener('pointermove', move, options);
  document.addEventListener('pointerup', finish, options);
  document.addEventListener('pointercancel', finish, options);
  viewport.addEventListener('scroll', cancel, options);
  window.addEventListener('blur', cancel, options);
  root.addEventListener('touchmove', touchMove, { ...options, passive: false });
  root.addEventListener('contextmenu', contextMenu, options);
  return () => {
    listeners.abort();
    cancel();
  };
}
