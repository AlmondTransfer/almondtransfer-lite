// A deployed instance's bot check (DECISIONS D43, D54), as its settings say it is: DEPLOYED_CHECK_ORIGIN,
// the check page's origin, when it has one; DEPLOYED_CHECK_TOKEN, Cloudflare's test token, when it runs
// on Cloudflare's test keys (staging), so that an automated browser passes. With real keys, Cloudflare
// refuses automated browsers: these tests then show the check loads and refuses a made-up token, and a
// person shows that it passes. Run with pnpm test:deployed.
//
// Seen failing on 2026-12-18, in all three engines, against a local server set up as each kind of
// instance (no check; Cloudflare's test keys; a secret that refuses, as real keys refuse the test
// token): with the server's check settings removed while its page still framed the check ("needs the
// check's token": a call without one passed); and with the check's host serving the app's files too
// ("set up as this instance says": /how answered 200).
import { expect, type Page } from "@playwright/test";
import {
  access,
  checkOrigin,
  checkToken,
  inPage,
  openTestPage,
  origin,
  outcome,
  test,
} from "./page.ts";

const DUMMY = "XXXX.DUMMY.TOKEN.XXXX";

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

const refusal = (said: { result: unknown } | { refused: string }) =>
  "refused" in said ? said.refused : "it passed";

/** The browser's complaints about policies, from every frame. */
function complaints(page: Page): string[] {
  const said: string[] = [];
  page.on("console", (message) => {
    if (/content security policy|content-security-policy/i.test(message.text()))
      said.push(message.text());
  });
  return said;
}

test("the bot check is set up as this instance says", async ({ request }) => {
  const html = await (
    await request.get(`${origin}/`, { headers: access })
  ).text();
  const csp =
    /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(
      html,
    )?.[1] ?? "";
  expect(csp).toMatch(/^default-src 'none'; /); // positive control: the policy was read
  const frameSrc = csp
    .split("; ")
    .find((part) => part.startsWith("frame-src "));
  if (checkOrigin === undefined) {
    expect(frameSrc).toBe("frame-src 'none'");
    return;
  }
  expect(frameSrc).toBe(`frame-src ${checkOrigin}`);
  const check = await request.get(`${checkOrigin}/`);
  expect(check.status()).toBe(200);
  const policy = check.headers()["content-security-policy"] ?? "";
  expect(policy).toContain(`frame-ancestors ${origin}`);
  expect(policy).toMatch(
    /script-src 'sha384-[A-Za-z0-9+/=]+' https:\/\/challenges\.cloudflare\.com;/,
  );
  expect(await check.text()).toContain(
    "https://challenges.cloudflare.com/turnstile/v0/api.js",
  );
  // The check page's origin serves nothing else: no app page, no API.
  expect((await request.get(`${checkOrigin}/how`)).status()).toBe(404);
  const api = await request.post(`${checkOrigin}/api/requests`, { data: {} });
  expect(api.status()).toBeGreaterThanOrEqual(400);
  expect(await api.text()).not.toContain("human-check");
});

test("asking for files needs the check's token, and a made-up one is refused", async ({
  page,
}) => {
  await openTestPage(page, origin);
  const without = await outcome(
    inPage(page).runTransfer(1024, { remove: true }),
  );
  if (checkOrigin === undefined) {
    expect(without).toHaveProperty("result");
    return;
  }
  expect(refusal(without)).toMatch(/\bhuman-check-failed\b/);
  if (checkToken === undefined) {
    // Real keys refuse Cloudflare's test token, as any token not made by the check.
    const madeUp = await outcome(
      inPage(page).runTransfer(1024, { remove: true, check: DUMMY }),
    );
    expect(refusal(madeUp)).toMatch(/\bhuman-check-failed\b/);
  }
  // Cloudflare's test secret passes any token at all (seen 2026-12-18), so on test keys only a call
  // without one is refused.
  if (checkToken !== undefined) {
    const passing = await outcome(
      inPage(page).runTransfer(1024, { remove: true, check: checkToken }),
    );
    expect(passing).toHaveProperty("result"); // positive control
  }
});

test("the app's page starts the check in its frame, and asks with its token", async ({
  page,
}) => {
  const said = complaints(page);
  const created: unknown[] = [];
  page.on("request", (sent) => {
    if (sent.url() === `${origin}/api/requests` && sent.method() === "POST")
      created.push(
        (JSON.parse(sent.postData() ?? "{}") as { check?: unknown }).check,
      );
  });
  await page.goto(`${origin}/ask`);
  await page.locator("#name").click(); // the first click starts the check
  if (checkOrigin === undefined) {
    await page.waitForTimeout(2000);
    await expect(page.locator(".human iframe")).toHaveCount(0);
    return;
  }
  await expect
    .poll(() => page.frames().map((frame) => originOf(frame.url())), {
      timeout: 20_000,
    })
    .toEqual(
      expect.arrayContaining([
        checkOrigin,
        "https://challenges.cloudflare.com",
      ]),
    );
  if (checkToken === undefined) {
    // Real keys: Cloudflare's widget loaded in the frame; a person shows that it passes.
    expect(said).toEqual([]);
    return;
  }
  await page.locator("label[for=expiresIn-600]").click(); // ends in 10 minutes
  await page.locator("button.ask").click();
  await expect(page.locator("#share-link")).toBeVisible({ timeout: 30_000 });
  expect(created).toEqual([checkToken]);
  expect(said).toEqual([]);
});
