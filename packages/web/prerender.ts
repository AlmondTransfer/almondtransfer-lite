// Draws the pages anyone may land on (SITE_PAGES) in a real browser, from the built app, and saves each
// into its own file with its words inside, its own title and description, and its address (D67). A
// search engine or an AI tool that runs no script then reads what a person sees; for a person, the
// script draws the page again as it loads. It starts from app.html as built: run it before
// writeSiteFiles. Needs Playwright's Chromium.
//
// The browser reaches nothing: each page is answered with app.html, every other request is refused,
// and a page that asked for anything but its fonts and icons is not saved, so no error is drawn into it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import {
  appData,
  headFor,
  originOf,
  replacedOnce,
  sitePages,
  withHead,
} from "./build.ts";

const EMPTY = '<div id="app"></div>';
/** What a page may ask for while it is drawn, and be refused without changing what it shows. */
const HARMLESS =
  /^\/(fonts\/[a-z0-9-]+\.woff2|favicon\.(svg|ico)|apple-touch-icon\.png|site\.webmanifest|icon-[a-z0-9-]+\.png)$/;

export async function prerender(
  out: string,
  appOrigin: string,
  withOperator: boolean,
): Promise<void> {
  const origin = originOf(appOrigin);
  const shell = readFileSync(join(out, "app.html"), "utf8");
  withHead(shell, "");
  replacedOnce(shell, EMPTY, "", "the empty app");
  const pages = sitePages(withOperator);
  const browser = await chromium.launch();
  try {
    for (const site of pages) {
      const context = await browser.newContext();
      const asked: string[] = [];
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin && url.pathname === site.path)
          return route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: shell,
          });
        if (url.origin !== origin || !HARMLESS.test(url.pathname))
          asked.push(url.href);
        return route.abort();
      });
      const page = await context.newPage();
      await page.goto(`${origin}${site.path}`);
      await page.locator('html[data-ready="true"]').waitFor();
      const drawn = await page.evaluate(() => ({
        title: document.title,
        app: document.getElementById("app")?.innerHTML ?? "",
      }));
      await context.close();
      if (asked.length > 0)
        throw new Error(
          `prerender: ${site.path} asked for ${asked.join(", ")}`,
        );
      if (drawn.app === "" || drawn.title.startsWith("Not found"))
        throw new Error(`prerender: ${site.path} was not drawn`);
      const head = headFor({
        title: drawn.title,
        description: site.description,
        origin,
        path: site.path,
        ...(site.path === "/" && { data: appData(origin) }),
      });
      writeFileSync(
        join(out, site.file),
        replacedOnce(
          withHead(shell, head),
          EMPTY,
          `<div id="app">${drawn.app}</div>`,
          "the empty app",
        ),
      );
    }
  } finally {
    await browser.close();
  }
}
