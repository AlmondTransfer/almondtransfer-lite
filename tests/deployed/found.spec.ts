// What search engines and AI tools read of a deployed instance (D67). One that scripts/deploy.ts built
// has its pages drawn into their own files, with their words, address and link preview, and robots.txt,
// sitemap.xml and llms.txt naming them; the self-hosting image has none of that, and both have their
// icons. Run with pnpm test:deployed.
//
// Seen failing on 2026-12-19: against staging before its pages were drawn (no words before the script,
// and no robots.txt of ours); against staging once drawn, before _headers named the text files' charset
// (Workers sent text/plain alone; wrangler dev adds the charset, so only a deploy shows it); and with
// DEPLOYED_IMAGE=1 against a local server holding a build drawn as scripts/deploy.ts draws one (words
// where none were expected, and a robots.txt).
import { expect, type Page } from "@playwright/test";
import {
  llmsTxtFor,
  robotsTxtFor,
  sitePages,
} from "../../packages/web/build.ts";
import { access, isImage, origin, test } from "./page.ts";

/** The words in #app of `html`, as a browser parses it with no script run. */
const wordsIn = (blank: Page, html: string): Promise<string> =>
  blank.evaluate((text) => {
    const parsed = new DOMParser().parseFromString(text, "text/html");
    return (parsed.getElementById("app")?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
  }, html);

/** The width and height a PNG says it has. */
function pngSize(bytes: Buffer): string {
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  return `${String(bytes.readUInt32BE(16))}x${String(bytes.readUInt32BE(20))}`;
}

test("each page anyone may land on carries its words, address and link preview before any script runs", async ({
  page,
  request,
}) => {
  for (const site of sitePages(!isImage)) {
    const reply = await request.get(`${origin}${site.path}`, {
      headers: access,
    });
    expect(reply.status(), site.path).toBe(200);
    const html = await reply.text();
    const words = await wordsIn(page, html);
    if (isImage) {
      expect(html).toContain('<div id="app">'); // positive control: the app's own page
      expect(words, site.path).toBe("");
      expect(html, site.path).not.toContain('rel="canonical"');
      continue;
    }
    expect(words.length, site.path).toBeGreaterThan(200);
    expect(html).toContain(
      `<link rel="canonical" href="${new URL(site.path, origin).href}" />`,
    );
    expect(html).toContain(
      `<meta property="og:image" content="${origin}/og-image.png" />`,
    );
  }
  if (isImage) return;
  const preview = await request.get(`${origin}/og-image.png`, {
    headers: access,
  });
  expect(preview.headers()["content-type"]).toBe("image/png");
  expect(pngSize(await preview.body())).toBe("1200x630");
});

test("robots.txt, sitemap.xml and llms.txt name the instance's pages, and the image has none", async ({
  request,
}) => {
  const get = (path: string) =>
    request.get(`${origin}${path}`, { headers: access });
  if (isImage) {
    for (const path of ["/robots.txt", "/sitemap.xml", "/llms.txt"])
      expect((await get(path)).status(), path).toBe(404);
    expect((await get("/favicon.svg")).status()).toBe(200); // positive control: it serves its files
    return;
  }
  const robots = await get("/robots.txt");
  expect(robots.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  // Cloudflare may put its own lines first, on a zone that has its managed robots.txt on.
  expect((await robots.text()).endsWith(robotsTxtFor(origin))).toBe(true);
  const sitemap = await get("/sitemap.xml");
  expect(sitemap.headers()["content-type"]).toMatch(/^application\/xml\b/);
  const locs = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)];
  expect(locs.map(([, loc]) => loc)).toEqual(
    sitePages(true).map((site) => new URL(site.path, origin).href),
  );
  const llms = await get("/llms.txt");
  expect(llms.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  expect(await llms.text()).toBe(llmsTxtFor(origin, true));
});

test("the icons are there, at the sizes the manifest and the page say", async ({
  request,
}) => {
  const get = (path: string) =>
    request.get(`${origin}${path}`, { headers: access });
  expect(pngSize(await (await get("/apple-touch-icon.png")).body())).toBe(
    "180x180",
  );
  const ico = await (await get("/favicon.ico")).body();
  expect([ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([1, 3]); // an icon, with three sizes
  expect([ico[6], ico[22], ico[38]]).toEqual([16, 32, 48]);
  const manifest = await get("/site.webmanifest");
  expect(manifest.headers()["content-type"]).toMatch(
    /^application\/manifest\+json\b/,
  );
  const { icons } = (await manifest.json()) as {
    icons: { src: string; sizes: string }[];
  };
  expect(icons.length).toBe(3);
  for (const icon of icons)
    expect(pngSize(await (await get(icon.src)).body()), icon.src).toBe(
      icon.sizes,
    );
});
