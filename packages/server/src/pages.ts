// The pages the app draws (packages/web/src/main.ts): the Ask tab, a request link, an inbox link, a share
// link, the page a share is managed from, the page an email's link opens (D75), How it works, Frequently asked questions, Report abuse, and the
// terms and privacy notice (which an instance without an operator draws as not found). Both servers
// answer these from the built pages, and nothing else unknown: a page drawn into a file of its own at
// deploy (packages/web/prerender.ts; D67) from that file, and every other one, or one without its file,
// from app.html.

export const isPage = (pathname: string): boolean =>
  /^\/(ask|how|faq|report|terms|privacy|[rosme]\/[A-Za-z0-9_-]{22})$/.test(
    pathname,
  );

/** The built file a page is answered from, without ".html", if the deploy drew it (prerender.ts); every
 * page has app.html to fall back on. */
export const pageFile = (pathname: string): string =>
  /^\/(ask|how|faq|terms|privacy)$/.test(pathname) ? pathname : "/app";

/** The page of one request or share. Search engines are told not to list it (X-Robots-Tag), so
 * a link posted in public is not found by search with what its page shows. */
export const isLinkPage = (pathname: string): boolean =>
  /^\/[rosme]\/[A-Za-z0-9_-]{22}$/.test(pathname);
