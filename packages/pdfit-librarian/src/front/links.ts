/** A book in this library: a same-origin viewer route, never a protocol-relative URL. */
export const internalHref = (href: string | undefined) => !!href && /^\/viewer\/[^/?#\\]+\/[^/?#\\]+(?:\?page=[1-9]\d*)?$/.test(href);
