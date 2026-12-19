// L5: the app loads nothing from other origins, and its CSP blocks any attempt to.
//
// Seen failing on 2026-12-17, each on all three engines:
// - "loads only from its own origin": with the CSP meta tag removed and
//   <script src="https://cdn.example.com/x.js"></script> added to index.html.
// - "the CSP blocks requests to other origins": with the CSP meta tag removed.
// - "does not name": on 2026-12-18, with the policy allowing any inline script ('unsafe-inline').
// - "from the browser's cache too": on 2026-12-18, with the policy naming the hash of other text.
import { expect, test } from "@playwright/test";

test("loads only from its own origin", async ({ page, baseURL }) => {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await page.goto("/");

  // Positive controls: the script ran, and the recording saw the page and the script.
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  expect(urls.length).toBeGreaterThanOrEqual(2);

  const origin = new URL(baseURL ?? "").origin;
  expect(urls.filter((url) => new URL(url).origin !== origin)).toEqual([]);
});

test("the CSP blocks requests to other origins", async ({ page }) => {
  await page.goto("/");
  const blocked = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        document.addEventListener(
          "securitypolicyviolation",
          (event) => {
            resolve(event.blockedURI);
          },
          {
            once: true,
          },
        );
        fetch("https://example.com/").catch(() => undefined);
        setTimeout(() => {
          resolve("no violation reported");
        }, 3000);
      }),
  );
  expect(blocked).toMatch(/^https:\/\/example\.com/);
});

test("the page runs its own script, from the browser's cache too", async ({
  page,
  browserName,
}) => {
  const said: string[] = [];
  page.on("console", (message) => {
    if (/integrity|content.security.policy|refused/i.test(message.text()))
      said.push(message.text());
  });
  const files: string[] = [];
  page.on("request", (request) => {
    if (["script", "stylesheet"].includes(request.resourceType()))
      files.push(request.url());
  });
  const sizes: { transfer: number; page: number }[] = [];
  for (const path of ["/", "/how", "/"]) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    sizes.push(
      await page.evaluate(() => {
        const [load] = performance.getEntriesByType(
          "navigation",
        ) as PerformanceNavigationTiming[];
        return {
          transfer: load?.transferSize ?? -1,
          page: load?.decodedBodySize ?? -1,
        };
      }),
    );
  }
  expect(said).toEqual([]);
  // The script and styles are inside the page, so no load asks for them (D49).
  expect(files).toEqual([]);
  // Positive control: the page holds the app. In Chromium the last load is the browser's cached copy,
  // asked for again and answered "not modified"; Playwright's Firefox and WebKit fetch it in full here.
  expect(sizes.every((size) => size.page > 100_000)).toBe(true);
  if (browserName === "chromium") expect(sizes[2]?.transfer).toBeLessThan(1000);
});

test("a script the page's policy does not name does not run, even a changed copy of its own", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { violations: seen });
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(event.violatedDirective);
    });
  });
  let changed = false;
  await page.route("/", async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const altered = html
      .replace(
        '<script type="module">',
        '<script type="module">document.documentElement.dataset.altered = "yes";',
      )
      .replace(
        "</head>",
        '<script>document.documentElement.dataset.injected = "yes";</script></head>',
      );
    changed =
      !html.includes("dataset.altered") &&
      altered.includes(
        '<script type="module">document.documentElement.dataset.altered',
      ) &&
      altered.includes("dataset.injected");
    await route.fulfill({ response, body: altered });
  });
  await page.goto("/");
  expect(changed).toBe(true);
  // Positive control: the browser saw both scripts and refused them.
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { violations: string[] }).violations.length,
      ),
    )
    .toBeGreaterThanOrEqual(2);
  expect(
    await page.evaluate(() => Object.keys(document.documentElement.dataset)),
  ).toEqual([]);
});
