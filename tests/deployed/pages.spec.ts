// A deployed instance's pages reach the browser as they were built: one script, ours, inside the page and
// named by its hash in the page's policy, and nothing added on the way (L5; D49), with every load, the
// first and those from the browser's cache, running it. Run with pnpm test:deployed.
//
// Seen failing on 2026-12-18 against staging as first deployed, before its fix: Cloudflare added its
// analytics script to the page, in all three engines; and WebKit refused the script and styles when they
// came back "not modified" (304). On 2026-12-19, for the page's data (D67): against staging before its
// pages were drawn (none); and with DEPLOYED_IMAGE=1 against a local server holding a drawn build.
import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { sourceUrl } from "../../packages/web/src/product.ts";
import { access, accessId, isImage, origin, test } from "./page.ts";

/** The browser's complaints: policy violations and failed integrity checks. */
function complaints(page: Page): string[] {
  const said: string[] = [];
  page.on("console", (message) => {
    if (
      /integrity|content security policy|content-security-policy/i.test(
        message.text(),
      )
    )
      said.push(message.text());
  });
  return said;
}

test("the page is ours alone, and loads again from the browser's cache", async ({
  page,
}) => {
  const said = complaints(page);
  const first = await page.goto(`${origin}/`);
  expect(first?.headers()["cache-control"]).toContain("no-transform");
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  const html = (await first?.text()) ?? "";
  const scripts = [...html.matchAll(/<script\b([^>]*)>([^]*?)<\/script>/g)];
  // Besides the app's script, a page drawn at deploy describes the app in data no browser runs (D67).
  const data = ' type="application/ld+json"';
  expect(scripts.map(([, attributes]) => attributes)).toEqual(
    isImage ? [' type="module"'] : [data, ' type="module"'],
  );
  for (const [, attributes, text] of scripts)
    if (attributes === data)
      expect(JSON.parse(text ?? "")).toHaveProperty("@type");
  const hash = createHash("sha384")
    .update(scripts.at(-1)?.[2] ?? "")
    .digest("base64");
  expect(html).toContain(`script-src 'sha384-${hash}';`);
  for (const path of ["/ask", "/how", "/terms", "/privacy", "/"]) {
    await page.goto(`${origin}${path}`);
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  }
  expect(said).toEqual([]);
});

// Seen failing on 2026-12-19 against a local server whose link pages lacked the header, and on 2026-12-22
// against one whose share links' pages did.
test("search engines are told not to list a link's page, and may list the others", async ({
  request,
}) => {
  const id = "AbCdEfGhIjKlMnOpQrSt_-";
  const links = ["r", "o", "s", "m"].map((kind) => `/${kind}/${id}`);
  for (const path of [...links, "/", "/ask", "/how"]) {
    const reply = await request.get(`${origin}${path}`, { headers: access });
    expect(reply.status(), path).toBe(200);
    expect(reply.headers()["x-robots-tag"], path).toBe(
      links.includes(path) ? "noindex" : undefined,
    );
  }
});

// Seen failing on 2026-12-18 against an instance not behind Access (a local server), in three engines.
test("a private instance is closed to everyone else", async ({ request }) => {
  test.skip(accessId === undefined, "the instance is public");
  const open = await request.get(`${origin}/`, {
    headers: access,
    maxRedirects: 0,
  });
  expect(open.status()).toBe(200); // positive control: the service token lets the tests in
  const closed = [
    await request.get(`${origin}/`, { maxRedirects: 0 }),
    await request.get(`${origin}/how`, { maxRedirects: 0 }),
    await request.post(`${origin}/api/requests`, {
      data: {},
      maxRedirects: 0,
    }),
    await request.get(`${origin}/`, {
      headers: { ...access, "CF-Access-Client-Secret": "wrong" },
      maxRedirects: 0,
    }),
  ];
  for (const answer of closed) {
    expect([302, 401, 403]).toContain(answer.status());
    if (answer.status() === 302)
      expect(new URL(answer.headers()["location"] ?? "").hostname).toMatch(
        /\.cloudflareaccess\.com$/,
      );
  }
});

// Seen failing on 2026-12-19: against staging before it had the file (404), and with it, before _headers
// named its charset (text/plain alone); and, for the image's side,
// with DEPLOYED_IMAGE=1 (then DEPLOYED_NO_OPERATOR) against a local server holding the file (200 where 404 was expected), and
// against one without its favicon (the positive control).
test("an instance that names who runs it says where to report a security problem (RFC 9116), and the image does not", async ({
  request,
}) => {
  const reply = await request.get(`${origin}/.well-known/security.txt`, {
    headers: access,
  });
  if (isImage) {
    expect(reply.status()).toBe(404);
    const icon = await request.get(`${origin}/favicon.svg`, {
      headers: access,
    });
    expect(icon.status()).toBe(200); // positive control: the instance serves its files
    return;
  }
  expect(reply.status()).toBe(200);
  expect(reply.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  const fields = new Map(
    (await reply.text())
      .trimEnd()
      .split("\n")
      .map((line) => line.split(": ", 2) as [string, string]),
  );
  expect(fields.get("Contact")).toBe(`${sourceUrl}/security/advisories/new`);
  expect(fields.get("Canonical")).toBe(`${origin}/.well-known/security.txt`);
  const left = Date.parse(fields.get("Expires") ?? "") - Date.now();
  expect(left).toBeGreaterThan(0);
  expect(left).toBeLessThan(365 * 24 * 60 * 60 * 1000);
});
