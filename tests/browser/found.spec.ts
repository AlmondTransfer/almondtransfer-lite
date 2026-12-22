// What a search engine or an AI tool reads of the app (D67). On the app as a deploy builds it, its pages
// drawn into their own files (scripts/test-browser.ts, at CHECKED): each page anyone may land on carries
// its words, title, description and address before any script runs, and the same words once the script
// has drawn it again; a link's page and Report abuse carry none. On every build: the icons and the
// manifest are there, at the sizes they say.
//
// Seen failing on 2026-12-19: with the prerendered pages left out of the hosted-like build (no words
// before the script); with How it works' drawn file holding the first page's words (not the same words
// after); with a link's page answered from the first page's file (pageFile giving /index); and with
// the manifest naming a 512-pixel icon by the 192-pixel file. On 2026-12-22, in Chromium, with a share's
// page answered from the first page's file, and with the address to share left as it was on the other tab.
import { expect, test, type Page } from "@playwright/test";
import { SITE_PAGES } from "../../packages/web/build.ts";

const CHECKED = "http://127.0.0.1:4174";
const ID = "AbCdEfGhIjKlMnOpQrSt_-";

/** The words in #app of `html`, as a browser parses it with no script run. */
const wordsIn = (blank: Page, html: string): Promise<string> =>
  blank.evaluate((text) => {
    const parsed = new DOMParser().parseFromString(text, "text/html");
    return (parsed.getElementById("app")?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
  }, html);

/** The width and height a PNG says it has. */
function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test("each page anyone may land on carries its words, title and address before any script runs, and the same words after", async ({
  page,
  context,
  request,
}) => {
  const blank = await context.newPage(); // about:blank: no policy, and no script of ours
  const said: string[] = [];
  page.on("console", (message) => {
    if (/content security policy|content-security-policy/i.test(message.text()))
      said.push(message.text());
  });
  for (const site of SITE_PAGES) {
    const raw = await (await request.get(`${CHECKED}${site.path}`)).text();
    const before = await wordsIn(blank, raw);
    expect(before.length, site.path).toBeGreaterThan(200);
    expect(raw).toContain(
      `<link rel="canonical" href="${new URL(site.path, CHECKED).href}" />`,
    );
    expect(raw).toContain(
      `<meta name="description" content="${site.description}" />`,
    );
    await page.goto(`${CHECKED}${site.path}`);
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    const after = ((await page.locator("#app").textContent()) ?? "")
      .replace(/\s+/g, " ")
      .trim();
    expect(before, site.path).toBe(after);
    expect(raw).toContain(`<title>${await page.title()}</title>`);
  }
  for (const path of [
    `/r/${ID}`,
    `/o/${ID}`,
    `/s/${ID}`,
    `/m/${ID}`,
    `/e/${ID}`,
    "/report",
  ]) {
    const raw = await (await request.get(`${CHECKED}${path}`)).text();
    expect(await wordsIn(blank, raw), path).toBe("");
    expect(raw, path).not.toContain('rel="canonical"');
  }
  // The address follows the tab, as phones share it and not the one in the address bar (D71).
  await page.goto(`${CHECKED}/`);
  const address = page.locator('link[rel="canonical"]');
  await expect(address).toHaveAttribute("href", `${CHECKED}/`);
  await page
    .getByRole("navigation", { name: "Share or ask" })
    .getByRole("link", { name: "Ask for files" })
    .click();
  await expect(address).toHaveAttribute("href", `${CHECKED}/ask`);
  expect(said).toEqual([]);
});

test("the icons and the manifest are there, at the sizes they say", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  const links = await page
    .locator("link[rel=icon], link[rel=apple-touch-icon], link[rel=manifest]")
    .evaluateAll((all) => all.map((link) => link.getAttribute("href") ?? ""));
  expect(links).toEqual([
    "/favicon.ico",
    "/favicon.svg",
    "/apple-touch-icon.png",
    "/site.webmanifest",
  ]);
  for (const href of links)
    expect((await request.get(href)).status(), href).toBe(200);
  expect(
    pngSize(await (await request.get("/apple-touch-icon.png")).body()),
  ).toEqual([180, 180]);
  const manifest = (await (await request.get("/site.webmanifest")).json()) as {
    icons: { src: string; sizes: string }[];
  };
  expect(manifest.icons.length).toBe(3);
  for (const icon of manifest.icons) {
    const [width, height] = pngSize(await (await request.get(icon.src)).body());
    expect(`${String(width)}x${String(height)}`, icon.src).toBe(icon.sizes);
  }
  const ico = await (await request.get("/favicon.ico")).body();
  expect([ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([1, 3]); // an icon, with three sizes
  expect([ico[6], ico[22], ico[38]]).toEqual([16, 32, 48]);
});
