const scaleProperty = '--comic-preview-text-scale';

export function fitPreviewBalloonText(area: HTMLElement, text: HTMLElement) {
  const bounds = area.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  text.style.removeProperty('font-size');
  text.style.removeProperty(scaleProperty);
  if (!text.textContent) return;
  const preferred = Number.parseFloat(text.ownerDocument.defaultView?.getComputedStyle(text).fontSize ?? '');
  if (!Number.isFinite(preferred) || preferred <= 0) return;

  const range = text.ownerDocument.createRange();
  range.selectNodeContents(text);
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  const textExtents = () => {
    const block = text.getBoundingClientRect();
    const glyphs = range.getBoundingClientRect();
    return {
      width: 2 * Math.max(centerX - block.left, block.right - centerX, centerX - glyphs.left, glyphs.right - centerX),
      height: 2 * Math.max(centerY - block.top, block.bottom - centerY, centerY - glyphs.top, glyphs.bottom - centerY),
    };
  };
  const fits = () => {
    const { width, height } = textExtents();
    return width <= bounds.width + 0.01 && height <= bounds.height + 0.01;
  };
  if (fits()) return;

  let low = Math.min(1, preferred);
  let high = preferred;
  text.style.fontSize = `${low}px`;
  if (!fits()) {
    // A browser minimum-font preference can prevent further shrinking via font-size.
    const { width, height } = textExtents();
    text.style.setProperty(scaleProperty, String(Math.min(bounds.width / width, bounds.height / height) * 0.99));
    return;
  }
  for (let step = 0; step < 8 && high - low > 0.05; step++) {
    const size = (low + high) / 2;
    text.style.fontSize = `${size}px`;
    if (fits()) low = size;
    else high = size;
  }
  text.style.fontSize = `${low}px`;
}
