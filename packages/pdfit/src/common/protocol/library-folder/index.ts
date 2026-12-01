export function normalizeNewFolderName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name === '.' || name === '..' || /[/\\\u0000-\u001f]/.test(name)) return null;
  return name.replace(/[?%*:|"<>]/g, '_');
}
