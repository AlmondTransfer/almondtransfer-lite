// A deployed instance's pages reach the browser as they were built: one script, ours, inside the page and
// named by its hash in the page's policy, and nothing added on the way (L5; D49), with every load, the
// first and those from the browser's cache, running it. Run with pnpm test:deployed.
//
// Seen failing on 2026-12-18 against staging as first deployed, before its fix: Cloudflare added its
// analytics script to the page, in all three engines; and WebKit refused the script and styles when they
// came back "not modified" (304).
import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { access, accessId, origin, test } from "./page.ts";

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
  expect(scripts.map(([, attributes]) => attributes)).toEqual([
    ' type="module"',
  ]);
  const hash = createHash("sha384")
    .update(scripts[0]?.[2] ?? "")
    .digest("base64");
  expect(html).toContain(`script-src 'sha384-${hash}';`);
  for (const path of ["/how", "/terms", "/privacy", "/"]) {
    await page.goto(`${origin}${path}`);
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  }
  expect(said).toEqual([]);
});

// Seen failing on 2026-12-19 against a local server whose link pages lacked the header.
test("search engines are told not to list a link's page, and may list the others", async ({
  request,
}) => {
  const id = "AbCdEfGhIjKlMnOpQrSt_-";
  for (const path of [`/r/${id}`, `/o/${id}`, "/", "/how"]) {
    const reply = await request.get(`${origin}${path}`, { headers: access });
    expect(reply.status(), path).toBe(200);
    expect(reply.headers()["x-robots-tag"], path).toBe(
      path.startsWith("/r/") || path.startsWith("/o/") ? "noindex" : undefined,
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
