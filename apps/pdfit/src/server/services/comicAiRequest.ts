/** Restrict the server-side credential to the ComicAI origin configured by the operator. */
export function comicAiRequest(origin: string | undefined, request: typeof fetch = fetch): typeof fetch {
  if (!origin) return request;
  const trusted = new URL(origin).origin;
  return (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input);
    if (target.origin !== trusted) throw new Error('ComicAI origin differs from the configured token origin');
    return request(input, { ...init, redirect: 'error' });
  };
}
