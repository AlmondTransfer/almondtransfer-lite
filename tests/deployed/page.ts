// The transfer test page (packages/client/test/browser/transfer-page.ts) opened at a deployed instance's
// origin. Playwright serves the page itself, inside the browser, at <origin>/deployed-test/: nothing is
// added to the instance. The page's requests are real: its API calls go to the instance's Worker, and its
// uploads and downloads to the instance's bucket, which judges them by this origin as it will the app's.
import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { build } from "esbuild";
import type {
  TransferOptions,
  TransferPage,
} from "../../packages/client/test/browser/transfer-page.ts";

export function setting(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(
      `${name} is not set: see ARCHITECTURE.md, "Hosted infrastructure", for pnpm test:deployed`,
    );
  return value;
}

/** The deployed instance, such as https://staging.example.app. */
export const origin = new URL(setting("DEPLOYED_ORIGIN")).origin;
/** Its bot check's page, if it has the check (D54). */
export const checkOrigin = process.env["DEPLOYED_CHECK_ORIGIN"]
  ? new URL(process.env["DEPLOYED_CHECK_ORIGIN"]).origin
  : undefined;
/** A token its check takes from an automated browser: Cloudflare's test token, on an instance that runs
 * on Cloudflare's test keys (staging). With real keys only a person can pass the check. */
export const checkToken = process.env["DEPLOYED_CHECK_TOKEN"];
/** Transfer options with the check's token, when there is one. */
export const withCheck = <T extends object>(options: T) =>
  checkToken === undefined ? options : { ...options, check: checkToken };

/** Whether the instance is the self-hosting image (scripts/test-compose.ts sets DEPLOYED_IMAGE), not one
 * scripts/deploy.ts built: the image names no one who runs it (D56), and its pages are not drawn at
 * deploy, so it has no security.txt, sitemap or llms.txt (D65, D67). */
export const isImage = process.env["DEPLOYED_IMAGE"] === "1";

/** An instance kept private behind Cloudflare Access (D55) lets the tests in by a service token. Its
 * headers go to the instance's origin only: not to its bucket, its check page or anywhere else. */
export const accessId = process.env["DEPLOYED_ACCESS_ID"];
export const access: Record<string, string> =
  accessId === undefined
    ? {}
    : {
        "CF-Access-Client-Id": accessId,
        "CF-Access-Client-Secret": setting("DEPLOYED_ACCESS_SECRET"),
      };

/** Lets the requests of a page, or of all of a browser's pages, into a private instance. */
export async function letIn(from: Page | BrowserContext): Promise<void> {
  if (accessId === undefined) return;
  await from.route(
    (url) => url.origin === origin,
    (route) =>
      route.fallback({ headers: { ...route.request().headers(), ...access } }),
  );
}

/** Playwright's test, with each page's requests to the instance carrying the service token. */
export const test = base.extend({
  page: async ({ page }, use) => {
    await letIn(page);
    await use(page);
  },
});

let script: Promise<string> | undefined;
const bundle = () =>
  (script ??= build({
    entryPoints: ["packages/client/test/browser/transfer-page.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2023",
    logLevel: "warning",
  }).then((result) => result.outputFiles[0]?.text ?? ""));

/** Opens the test page at `at`, an origin, and waits for its functions. */
export async function openTestPage(page: Page, at: string): Promise<void> {
  const js = await bundle();
  expect(js).toContain("runTransfer");
  const bucket = new URL(setting("S3_ENDPOINT")).origin;
  await page.route(
    (url) => url.origin === at && url.pathname.startsWith("/deployed-test/"),
    (route) =>
      new URL(route.request().url()).pathname.endsWith(".js")
        ? route.fulfill({ contentType: "text/javascript", body: js })
        : route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ${bucket}"><script type="module" src="/deployed-test/run.js"></script>`,
          }),
  );
  await page.goto(`${at}/deployed-test/`);
  await page.waitForFunction(() => "runTransfer" in window);
  expect(await page.evaluate(() => location.origin)).toBe(at);
}

/** The limits a visitor has each minute are real here (D48), and three browsers' tests together make more
 * new links than one visitor may. A test told to wait does, as a person would. */
const MINUTE = 61_000;
async function patiently<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!/\btoo-many-tries\b/.test(String(error))) throw error;
    base.setTimeout(base.info().timeout + MINUTE);
    await new Promise((resolve) => setTimeout(resolve, MINUTE));
    return attempt();
  }
}

/** Presses the button that makes a link, waiting as `patiently` does: the link shown, and the tries made. */
export async function linkFrom(page: Page, button: string) {
  let tries = 1;
  const shown = page.locator("#share-link");
  const told = page.getByText("Too many tries from your connection.");
  await page.locator(button).click();
  await expect(shown.or(told)).toBeVisible({ timeout: 30_000 });
  if (await told.isVisible()) {
    base.setTimeout(base.info().timeout + MINUTE);
    await page.waitForTimeout(MINUTE);
    tries++;
    await page.locator(button).click();
    await expect(shown).toBeVisible({ timeout: 30_000 });
  }
  return { link: (await shown.textContent()) ?? "", tries };
}

export const inPage = (page: Page) => ({
  runTransfer: (size: number, options: TransferOptions) =>
    patiently(() =>
      page.evaluate(
        ([size, options]) =>
          (window as unknown as TransferPage).runTransfer(size, options),
        [size, options] as const,
      ),
    ),
  probePut: (url: string, size: number) =>
    page.evaluate(
      ([url, size]) => (window as unknown as TransferPage).probePut(url, size),
      [url, size] as const,
    ),
  probeRange: (url: string, range: string) =>
    page.evaluate(
      ([url, range]) =>
        (window as unknown as TransferPage).probeRange(url, range),
      [url, range] as const,
    ),
});

/** What a call in the page gave: its result, or the message of the error it threw. */
export const outcome = <T>(call: Promise<T>) =>
  call.then(
    (result) => ({ result }),
    (error: unknown) => ({
      refused: error instanceof Error ? error.message : String(error),
    }),
  );
