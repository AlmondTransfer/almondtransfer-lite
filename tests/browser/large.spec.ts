// L4: a 5 GiB file is encrypted and decrypted in a real browser tab, as an upload and a download would,
// at flat memory. It runs alone (pnpm test:large, one worker) so that one browser's memory is measured.
// CI runs it at 5 GiB on every push; the local gate runs it at 1 GiB (LARGE_GIB=1), which is less
// sensitive: see below.
//
// "Flat" is judged by the floor of the browser's memory (its lowest point in each GiB processed): engines
// free garbage late, Firefox in large swings, so peaks say little, but anything kept raises the floor.
// Chromium also reports what is still held after a forced garbage collection.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import type { Result } from "../../packages/crypto/test/browser/large-page.ts";
import { browserMemory, floor as floorOf, type Sample } from "../memory.ts";

const MiB = 2 ** 20;
const SIZE = Number(process.env["LARGE_GIB"] ?? "5") * 2 ** 30;
const SAMPLE_EVERY = 16 * MiB; // often enough to catch each low point between Firefox's late frees
const WINDOW = SIZE / 5; // the floors are compared by fifths of the file

// Seen failing on 2026-12-17 in all three engines with decryptBody keeping every 8th chunk (640 MiB at
// 5 GiB): floor growth 341 MiB in Chromium (which also held 645 MiB after GC), 441 in Firefox, 300 in
// WebKit; honest runs: 8, -17 and -32. With samples every 64 MiB instead of 16, Firefox missed that leak.
// At 1 GiB on 2026-12-18 the same break (128 MiB kept) failed Chromium (held after GC 7.5 to 132 MiB) and
// Firefox (floor growth 293), but not WebKit (56): at that size WebKit's check misses a leak this small.
test("a 5 GiB file round-trips in the browser at flat memory", async ({
  page,
  browser,
  browserName,
}) => {
  test.setTimeout(30 * 60_000);
  expect(Number.isInteger(SIZE / 2 ** 30) && SIZE > 0).toBe(true);
  const bundle = await build({
    entryPoints: ["packages/crypto/test/browser/large-page.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2023",
    logLevel: "warning",
  });
  const script = bundle.outputFiles[0]?.text ?? "";
  expect(script).toContain("runLarge");
  await page.route("**/large-test/**", (route) =>
    new URL(route.request().url()).pathname.endsWith(".js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'"><script type="module" src="/large-test/run.js"></script>`,
        }),
  );

  const rss = browserMemory(browser, browserName);

  const cdp =
    browserName === "chromium"
      ? await page.context().newCDPSession(page)
      : undefined;
  const samples: Sample[] = [];
  await page.exposeFunction("sample", async (at: number) => {
    let retained: number | null = null;
    if (cdp) {
      await cdp.send("HeapProfiler.collectGarbage");
      const usage = (await cdp.send("Runtime.getHeapUsage")) as {
        usedSize: number;
        backingStorageSize?: number;
      };
      retained = (usage.usedSize + (usage.backingStorageSize ?? 0)) / MiB;
    }
    samples.push({ at, ...rss(), retained });
  });

  await page.goto("/large-test/");
  await page.waitForFunction(() => "runLarge" in window);
  const started = Date.now();
  const result = await page.evaluate(
    ([size, every]) =>
      (
        window as unknown as {
          runLarge: (size: number, every: number) => Promise<Result>;
        }
      ).runLarge(size, every),
    [SIZE, SAMPLE_EVERY] as const,
  );
  const seconds = (Date.now() - started) / 1000;

  const floor = (from: number, to: number) => floorOf(samples, from, to);
  const floors = Array.from({ length: SIZE / WINDOW }, (_, i) =>
    floor(i * WINDOW, (i + 1) * WINDOW),
  );
  const retained = samples.map((s) => s.retained ?? Number.NaN);
  const peak = Math.max(...samples.map((s) => s.rss));
  // The lowest floor of the last two fifths against the lowest of the first three: one noisy fifth
  // (Firefox) does not decide it, and anything kept in proportion to the file raises the later floors.
  const growth = Math.min(...floors.slice(3)) - Math.min(...floors.slice(0, 3));
  console.log(
    `${browserName}: ${String(SIZE / 2 ** 30)} GiB in ${seconds.toFixed(0)} s, ${String(samples[0]?.processes)} processes; ` +
      `memory floor per fifth, MiB: ${floors.map((f) => f.toFixed(0)).join(" ")} (growth ${growth.toFixed(0)}); peak ${peak.toFixed(0)} MiB` +
      (cdp
        ? `; held after GC, MiB: ${Math.min(...retained).toFixed(1)} to ${Math.max(...retained).toFixed(1)}`
        : ""),
  );

  // The file is the size asked for and arrived intact; every sample was taken; the processes were found.
  expect(result).toEqual({ received: SIZE, mismatchAt: -1 });
  expect(samples.map((s) => s.at)).toEqual(
    Array.from(
      { length: SIZE / SAMPLE_EVERY },
      (_, i) => (i + 1) * SAMPLE_EVERY,
    ),
  );
  expect(samples.every((s) => s.processes >= 2)).toBe(true);

  expect(growth).toBeLessThan(256);
  if (cdp)
    expect(Math.max(...retained) - Math.min(...retained)).toBeLessThan(32);
});
