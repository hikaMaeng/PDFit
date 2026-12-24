// Answers cite pages as [PDF p. 12], [PDF p. 12-14] or [PDF pp. 3, 7]. Each number becomes
// its own in-viewer link; existing Markdown links and code are left untouched.
const citation = /(`{1,3}[\s\S]*?`{1,3})|\[PDF\s+pp?\.?\s*(\d+(?:\s*[-–~,]\s*\d+)*)\](?!\()/gi;

export function citationMarkdown(answer: string): string {
  return answer.replace(citation, (match, code: string | undefined, pages: string | undefined) => {
    if (code || !pages) return match;
    const parts = pages.split(/(\s*[-–~,]\s*)/);
    return parts.map((part, index) => index % 2 ? part.trim() + (part.includes(',') ? ' ' : '')
      : `[${index ? '' : 'PDF p. '}${part}](#pdfit-page-${part})`).join('');
  });
}

export function pageFromHref(href: string | undefined): number | null {
  const page = Number(/^#pdfit-page-(\d+)$/.exec(href ?? '')?.[1]);
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

/** Another book in this library: a same-origin viewer route, never a protocol-relative URL. */
export const internalHref = (href: string | undefined) => !!href && /^\/viewer\/[^/?#\\]+\/[^/?#\\]+(?:\?page=[1-9]\d*)?$/.test(href);
