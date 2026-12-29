// Shared by the browser fallback and the account's cached OCR reader.
export async function savedPages(from: number, last: number, read: (indices: number[]) => Promise<(string | null)[]>) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(last) || from < 1 || last < from) throw new Error('Invalid page range');
  const to = Math.min(last, from + 39);
  const pages: { page: number; text: string }[] = [], missing: number[] = [];
  let size = 0, end = from - 1;
  while (end < to && size < 80_000) {
    const indices = Array.from({ length: Math.min(4, to - end) }, (_, offset) => end + offset);
    const texts = await read(indices);
    if (texts.length !== indices.length) throw new Error('Incomplete OCR response');
    for (const text of texts) {
      const page = ++end;
      if (text?.trim()) { pages.push({ page, text }); size += text.length; }
      else missing.push(page);
    }
  }
  return { from, to: end, ...(end < last && { nextFrom: end + 1 }), missing, pages };
}
