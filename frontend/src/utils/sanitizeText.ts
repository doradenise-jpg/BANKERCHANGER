// Defence-in-depth for API-sourced strings (fighter names, market titles).
// React already escapes text children, so these values must still never be
// rendered via dangerouslySetInnerHTML. This strips markup/control characters
// so the text is safe even if it later reaches a non-React sink.

/** Remove HTML tags and control characters, collapsing whitespace. */
export function sanitizeText(input: string): string {
  return input
    .replace(/<[^>]*>?/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Return the URL only if it is http(s) or a relative path; otherwise undefined. */
export function sanitizeUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const u = new URL(input, 'http://placeholder.invalid');
    return u.protocol === 'http:' || u.protocol === 'https:' ? input : undefined;
  } catch {
    return undefined;
  }
}
