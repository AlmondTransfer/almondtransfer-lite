// The bot check (DECISIONS D43, D54), in each engine: the app with the check on, Cloudflare's own
// Turnstile script in the check page's frame, and Cloudflare's siteverify, both with Cloudflare's test
// keys, which pass in automated browsers (scripts/test-browser.ts starts this server, at CHECKED, with
// its check page at CHECK: the same server, another origin).
//
// Seen failing on 2026-12-18, each in all three engines, each break applied and then undone:
// - "carry a token": with ask.ts sending no token (refused, so no links were shown); and with send.ts
//   sending the token with every file of a delivery (the second file's call held it).
// - "a share carries one token": on 2026-12-22, in Chromium, with share.ts sending no token (refused), and
//   with a token sent with each file too.
// - "cannot read": with the check page served at the app's own origin (the app built to frame its own
//   origin, and the server answering frame loads there with the check page): the frame read the
//   inbox's storage ("read: 1").
// - "only from its check frame": with human.ts reading messages from any origin and any window (the
//   forged token was sent).
// - "is told": with human.ts ignoring the check page's "error" (the page waited, and said nothing).
// - "only where there is one": with human.ts saying every instance has the check.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type Request } from "@playwright/test";

const CHECKED = "http://127.0.0.1:4174";
const CHECK = "http://localhost:4174";
/** The token Cloudflare's test sitekeys make. */
const DUMMY = "XXXX.DUMMY.TOKEN.XXXX";

/** The bodies of the API calls this page makes to `path`, as sent. */
function bodiesTo(page: Page, path: RegExp): Record<string, unknown>[] {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    if (
      url.origin === CHECKED &&
      path.test(url.pathname) &&
      request.method() === "POST"
    )
      bodies.push(
        JSON.parse(request.postData() ?? "{}") as Record<string, unknown>,
      );
  });
  return bodies;
}

async function ask(page: Page) {
  await page.goto(`${CHECKED}/ask`);
  await page.locator("button.ask").click();
  await expect(page.locator("#share-link")).toBeVisible({ timeout: 30_000 });
  const share = (await page.locator("#share-link").textContent()) ?? "";
  expect(share).toMatch(/^http:\/\/127\.0\.0\.1:4174\/r\/[\w-]{22}#[\w-]{43}$/);
  return { share, id: new URL(share).pathname.slice(3) };
}

/** The frame the app made for the check page, wherever it was loaded from. */
async function checkFrame(page: Page) {
  const element = await page.locator(".human iframe").elementHandle();
  const frame = await element.contentFrame();
  if (!frame) throw new Error("no check frame");
  return frame;
}

test("with the bot check, asking, sending and reporting each carry a token from the check page", async ({
  page,
  browser,
}) => {
  const created = bodiesTo(page, /^\/api\/requests$/);
  const { share, id } = await ask(page);
  expect(created.map((body) => body["check"])).toEqual([DUMMY]);
  expect((await checkFrame(page)).url()).toBe(`${CHECK}/`);

  // Two files sent with one press: one check, carried by the first.
  const sender = await browser.newPage();
  const files = bodiesTo(sender, /^\/api\/requests\/[\w-]{22}\/files$/);
  await sender.goto(share);
  await sender
    .locator("input[type=file]:not([webkitdirectory])")
    .setInputFiles([
      { name: "one.txt", mimeType: "text/plain", buffer: Buffer.from("one") },
      { name: "two.txt", mimeType: "text/plain", buffer: Buffer.from("two") },
    ]);
  await sender.locator("button.send").click();
  await expect(sender.locator(".sent-title")).toHaveText("Sent.", {
    timeout: 30_000,
  });
  expect(files.map((body) => body["check"])).toEqual([DUMMY, undefined]);

  const reports = bodiesTo(sender, /^\/api\/requests\/[\w-]{22}\/report$/);
  await sender.goto(`${CHECKED}/report`);
  await sender.locator("#report-link").fill(`${CHECKED}/r/${id}`);
  await sender.locator("input[name=reason][value=phishing]").check();
  await sender.locator("#report-details").fill("It asks for a bank password.");
  await sender.getByRole("button", { name: "Send report" }).click();
  await expect(sender.locator(".sent-text")).toHaveText(
    "Thank you. Your report was sent.",
    { timeout: 30_000 },
  );
  expect(reports.map((body) => body["check"])).toEqual([DUMMY]);
});

test("with the bot check, a share carries one token, when it is made, and its files none", async ({
  page,
}) => {
  const created = bodiesTo(page, /^\/api\/shares$/);
  const files = bodiesTo(page, /^\/api\/requests\/[\w-]{22}\/files$/);
  await page.goto(`${CHECKED}/`);
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles([
    { name: "one.txt", mimeType: "text/plain", buffer: Buffer.from("one") },
    { name: "two.txt", mimeType: "text/plain", buffer: Buffer.from("two") },
  ]);
  await page.locator("button.send").click();
  await expect(page.locator("#share-link")).toBeVisible({ timeout: 30_000 });
  expect(created.map((body) => body["check"])).toEqual([DUMMY]);
  expect(files.map((body) => "check" in body)).toEqual([false, false]);
});

test("the check page cannot read the app's storage or page, where the inbox is kept", async ({
  page,
}) => {
  const { id } = await ask(page);
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  expect(saved).toContain(id); // positive control: the inbox is saved on this origin
  const frame = await checkFrame(page);
  const reach = await frame.evaluate(() => {
    const attempt = (read: () => unknown) => {
      try {
        return `read: ${String(read())}`;
      } catch (error) {
        return error instanceof Error ? error.name : "error";
      }
    };
    return {
      storage: attempt(() => parent.localStorage.length),
      page: attempt(() => parent.document.title),
      own: JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
      origin: location.origin,
    };
  });
  expect(reach.storage).toBe("SecurityError");
  expect(reach.page).toBe("SecurityError");
  expect(reach.own).not.toContain(id);
  expect(reach.origin).toBe(CHECK);
});

test("the app takes a token only from its check frame", async ({ page }) => {
  const created = bodiesTo(page, /^\/api\/requests$/);
  await page.goto(`${CHECKED}/ask`);
  await page.locator("#name").click(); // starts the check
  // Messages from this page itself, which is not the frame or its origin, again and again.
  await page.evaluate(() => {
    setInterval(() => {
      window.postMessage({ kind: "token", token: "FORGED.TOKEN" }, "*");
    }, 20);
  });
  await expect
    .poll(() => page.frames().some((frame) => frame.url() === `${CHECK}/`))
    .toBe(true);
  await page.waitForTimeout(3000);
  await page.locator("button.ask").click();
  await expect(page.locator("#share-link")).toBeVisible({ timeout: 30_000 });
  expect(created.map((body) => body["check"])).toEqual([DUMMY]);
});

test("when the check fails, the person is told, and nothing is asked of the server", async ({
  page,
}) => {
  // The check page built with Cloudflare's test sitekey that always fails, with its own headers.
  const dir = process.env["CHECK_FAILS_DIR"] ?? "";
  const headers = Object.fromEntries(
    readFileSync(join(dir, "_headers"), "utf8")
      .split("\n")
      .flatMap((line) => {
        const header = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
        return header?.[1] && header[2] ? [[header[1], header[2]]] : [];
      }),
  );
  let served = 0;
  await page.route(`${CHECK}/`, async (route) => {
    served++;
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers,
      body: readFileSync(join(dir, "index.html"), "utf8"),
    });
  });
  const created = bodiesTo(page, /^\/api\/requests$/);
  await page.goto(`${CHECKED}/ask`);
  await page.locator("button.ask").click();
  await expect(
    page.getByText(
      "We couldn't check that you're a person. Reload the page and try again.",
    ),
  ).toBeVisible({ timeout: 30_000 });
  expect(served).toBe(1); // positive control: the failing check page was the one shown
  expect(created).toEqual([]);
  await expect(page.locator("button.ask")).toBeEnabled();
});

test("How it works and the questions say what the check is, only where there is one", async ({
  page,
}) => {
  const said = "Cloudflare sees your IP address";
  for (const path of ["/how", "/faq"]) {
    await page.goto(`${CHECKED}${path}`);
    await expect(page.locator("main")).toContainText(said);
    // The same pages without the check: drawn (positive control), and silent about it.
    await page.goto(`http://127.0.0.1:4173${path}`);
    await expect(page.locator("main h2").first()).toBeVisible();
    await expect(page.locator("main")).not.toContainText(said);
  }
});

// D61. Seen failing on 2026-12-19, in all three engines: with how.ts ignoring the build's setting (the
// hosted build said nothing), and with the line always shown (the plain build said it).
test("How it works says the connections are post-quantum only where the build says so", async ({
  page,
}) => {
  const said = "also use post-quantum key exchange";
  await page.goto(`${CHECKED}/how`);
  await expect(page.locator("main")).toContainText(said);
  // The plain build, as the Docker image: drawn (positive control), and silent about it.
  await page.goto("http://127.0.0.1:4173/how");
  await expect(page.locator("main h2").first()).toBeVisible();
  await expect(page.locator("main")).not.toContainText(said);
});
