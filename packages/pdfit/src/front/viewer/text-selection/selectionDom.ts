const TEXT_RUN = '[data-pdf-text-run]';
const TEXT_LAYER = '[data-pdf-document-text]';

function elementOf(node: Node | null) {
  return node instanceof Element ? node : node?.parentElement;
}

export function isPdfTextRun(target: EventTarget | null) {
  return target instanceof Element && target.closest(TEXT_RUN) !== null;
}

export function pdfTextCaretAt(x: number, y: number) {
  const caret = document.caretRangeFromPoint?.(x, y);
  const node = caret?.startContainer;
  if (!(node instanceof Text)) return null;
  const layer = node.parentElement?.closest(TEXT_RUN)?.closest(TEXT_LAYER);
  return layer && caret ? { layer, node, offset: caret.startOffset } : null;
}

const TEXT_DRAG_MARGIN = 6;

export function nearbyPdfTextCaret(x: number, y: number) {
  for (let distance = 1; distance <= TEXT_DRAG_MARGIN; distance++) {
    for (const probeX of [x - distance, x + distance]) {
      if (!isPdfTextRun(document.elementFromPoint(probeX, y))) continue;
      const caret = pdfTextCaretAt(probeX, y);
      if (caret) return caret;
    }
  }
  return null;
}

export function activePdfTextSelection() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const layer = elementOf(selection.anchorNode)?.closest(TEXT_LAYER);
  return layer && layer.contains(selection.focusNode) ? { layer, selection } : null;
}

export function selectedPdfText(layer: HTMLElement) {
  const active = activePdfTextSelection();
  if (!active || active.layer !== layer) return '';
  const range = active.selection.getRangeAt(0);
  let text = '';
  for (const run of layer.querySelectorAll<HTMLElement>(TEXT_RUN)) {
    const node = run.firstChild;
    if (!node?.textContent || !range.intersectsNode(node)) continue;
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.textContent.length;
    const selected = node.textContent.slice(start, end);
    if (!selected) continue;
    if (text) text += run.dataset.before ?? '';
    text += selected;
  }
  return text;
}

/**
 * Range of the only occurrence of a phrase. A quotation taken from OCR rarely keeps the line breaks and
 * spacing of the text layer, so a phrase without an exact occurrence is compared with whitespace removed.
 */
export function findPhrase(text: string, phrase: string): [number, number] | null {
  const exact = text.indexOf(phrase);
  if (exact >= 0) return text.indexOf(phrase, exact + 1) < 0 ? [exact, exact + phrase.length] : null;
  const offsets: number[] = [];
  let packed = '';
  for (let index = 0; index < text.length; index++) {
    if (/\s/.test(text[index])) continue;
    packed += text[index];
    offsets.push(index);
  }
  const needle = phrase.replace(/\s+/g, '');
  const start = needle ? packed.indexOf(needle) : -1;
  if (start < 0 || packed.indexOf(needle, start + 1) >= 0) return null;
  return [offsets[start], offsets[start + needle.length - 1] + 1];
}

/**
 * Joins the client rectangles of a text range into one rectangle per printed line. A text layer can give
 * one glyph a box several times taller than its neighbours, so a line takes the median top and bottom.
 */
export function lineRects(rects: ReadonlyArray<{ left: number; top: number; right: number; bottom: number }>) {
  const median = (values: number[]) => values.sort((left, right) => left - right)[values.length >> 1];
  const lines: { left: number; right: number; tops: number[]; bottoms: number[] }[] = [];
  for (const rect of rects) {
    if (rect.right - rect.left < 1 || rect.bottom - rect.top < 1) continue;
    const line = lines.find(item => {
      const top = median([...item.tops]), bottom = median([...item.bottoms]);
      return Math.abs((rect.top + rect.bottom) - (top + bottom)) < Math.min(rect.bottom - rect.top, bottom - top);
    });
    if (!line) { lines.push({ left: rect.left, right: rect.right, tops: [rect.top], bottoms: [rect.bottom] }); continue; }
    line.left = Math.min(line.left, rect.left); line.right = Math.max(line.right, rect.right);
    line.tops.push(rect.top); line.bottoms.push(rect.bottom);
  }
  return lines.map(line => ({ left: line.left, top: median(line.tops), right: line.right, bottom: median(line.bottoms) }));
}

export function selectPdfPhrase(page: HTMLElement, phrase: string) {
  const runs: Array<{ node: Text; start: number; end: number }> = [];
  let text = '';
  for (const run of page.querySelectorAll<HTMLElement>(TEXT_RUN)) {
    const node = run.firstChild;
    if (!(node instanceof Text) || !node.length) continue;
    if (runs.length) text += run.dataset.before ?? '';
    const start = text.length;
    text += node.data;
    runs.push({ node, start, end: text.length });
  }
  const found = findPhrase(text, phrase);
  if (!found) return false;
  const [start, end] = found;
  const first = runs.find(run => start >= run.start && start < run.end);
  const last = runs.find(run => end > run.start && end <= run.end);
  const selection = window.getSelection();
  if (!first || !last || !selection) return false;
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function copyPdfText(event: ClipboardEvent, layer: HTMLElement) {
  if (!event.clipboardData || elementOf(event.target as Node | null)?.closest('input, textarea, [contenteditable="true"]')) return;
  const text = selectedPdfText(layer);
  if (!text) return;
  event.clipboardData.setData('text/plain', text);
  event.preventDefault();
}
