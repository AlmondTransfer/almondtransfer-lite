// The pages the app draws from index.html (packages/web/src/main.ts): an inbox link, a request link, How
// it works, Frequently asked questions, Report abuse, and the terms and privacy notice (which an instance
// without an operator draws as not found). Both servers answer these with index.html, and nothing else
// unknown.

export const isPage = (pathname: string): boolean =>
  /^\/(how|faq|report|terms|privacy|[ro]\/[A-Za-z0-9_-]{22})$/.test(pathname);

/** A request link's or an inbox link's page. Search engines are told not to list it (X-Robots-Tag), so
 * a link posted in public is not found by search with what its page shows. */
export const isLinkPage = (pathname: string): boolean =>
  /^\/[ro]\/[A-Za-z0-9_-]{22}$/.test(pathname);
