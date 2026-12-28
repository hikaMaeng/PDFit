// Tesseract encodes a canvas asynchronously before posting the job. Finish that
// step here so a page change cannot terminate the worker midway through encoding.
export async function ocrImage(canvas: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted();
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
  signal.throwIfAborted();
  if (!blob) throw new Error('OCR canvas encoding failed');
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  return new Uint8Array(bytes);
}
