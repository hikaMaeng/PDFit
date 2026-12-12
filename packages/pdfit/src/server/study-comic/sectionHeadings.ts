export function headingParts(value: string) {
  const normalized = value.normalize('NFKC').trim().toLowerCase();
  const prefix = normalized.match(/^(\d+(?:\.\d+)+)\.?(?:\s+|$)/u);
  return { number: prefix?.[1], title: normalized.slice(prefix?.[0].length).replace(/\s+/gu, '') };
}

export function headingBounds(lines: string[], title: string, from = 0) {
  const target = headingParts(title);
  if (!target.title) return null;
  for (let start = from; start < lines.length; start++) {
    if (!lines[start]!.trim()) continue;
    let heading = '';
    for (let end = start; end < Math.min(start + 4, lines.length); end++) {
      heading += ' ' + lines[end]!;
      const candidate = headingParts(heading);
      if (candidate.number && target.number && candidate.number !== target.number) break;
      if (candidate.title === target.title && (!target.number || candidate.number === target.number)) return { start, end: end + 1 };
      if (!target.title.startsWith(candidate.title)) break;
    }
  }
  return null;
}

export function textBeforeHeading(text: string, heading: string) {
  const lines = text.split(/\r?\n/);
  const boundary = headingBounds(lines, heading);
  if (!boundary) return '';
  const prefix = lines.slice(0, boundary.start).join('\n').trim();
  return /[\p{L}]/u.test(prefix) ? prefix : '';
}
