// L4 on a deployed instance: a 5 GiB file is encrypted in a browser tab, uploaded part by part to the
// instance's bucket, downloaded and decrypted, at flat memory, and then deleted. Run alone with
// pnpm test:deployed:large. DEPLOYED_LARGE_GIB sets a smaller size, for checking the test itself.
//
// The guard is what Chromium still holds after a forced garbage collection, sampled every 16 MiB sent and
// received. The floors of the browser's resident memory (tests/browser/large.spec.ts) are logged for the
// upload and the download, but not asserted: on macOS they missed the leak below, most likely because
// the system compresses memory that nothing touches.
//
// Seen failing on 2026-12-18 against staging at 1 GiB, with the test page keeping every piece it sent and
// received (2 GiB): held after GC rose from 54 to 2053 MiB, while the floors did not rise.
import { bodySize } from "../../packages/crypto/src/index.ts";
import { expect } from "@playwright/test";
import { browserMemory, floor, type Sample } from "../memory.ts";
import { inPage, openTestPage, origin, test, withCheck } from "./page.ts";

const MiB = 2 ** 20;
const GiB = 2 ** 30;
const SIZE = Number(process.env["DEPLOYED_LARGE_GIB"] ?? "5") * GiB;
const SAMPLE_EVERY = 16 * MiB;
const WINDOWS = 5; // per half

test("a 5 GiB file goes up to the bucket and comes back at flat memory", async ({
  page,
  browser,
  browserName,
}) => {
  test.setTimeout(4 * 60 * 60_000);
  expect(Number.isInteger(SIZE / GiB) && SIZE > 0).toBe(true);
  const rss = browserMemory(browser, browserName);
  const cdp =
    browserName === "chromium"
      ? await page.context().newCDPSession(page)
      : undefined;
  const samples: Sample[] = [];
  const body = bodySize(SIZE);
  let uploadedAt = 0;
  const started = Date.now();
  await page.exposeFunction("sample", async (at: number) => {
    if (uploadedAt === 0 && at > body) uploadedAt = Date.now();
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

  await openTestPage(page, origin);
  const result = await inPage(page).runTransfer(
    SIZE,
    withCheck({ sampleEvery: SAMPLE_EVERY, remove: true }),
  );
  const seconds = (Date.now() - started) / 1000;

  const halves = [
    { name: "upload", from: 0, length: body },
    { name: "download", from: body, length: SIZE },
  ].map(({ name, from, length }) => {
    const width = length / WINDOWS;
    const floors = Array.from({ length: WINDOWS }, (_, i) =>
      floor(samples, from + i * width, from + (i + 1) * width),
    );
    const growth =
      Math.min(...floors.slice(3)) - Math.min(...floors.slice(0, 3));
    return { name, floors, growth };
  });
  const retained = samples.map((s) => s.retained ?? Number.NaN);
  const peak = Math.max(...samples.map((s) => s.rss));
  console.log(
    `${browserName} at ${origin}: ${String(SIZE / GiB)} GiB up in ${((uploadedAt - started) / 1000).toFixed(0)} s, ` +
      `down in ${((Date.now() - uploadedAt) / 1000).toFixed(0)} s (${seconds.toFixed(0)} s in all); request ${result.requestId}; ` +
      halves
        .map(
          (h) =>
            `${h.name} memory floors, MiB: ${h.floors.map((f) => f.toFixed(0)).join(" ")} (growth ${h.growth.toFixed(0)})`,
        )
        .join("; ") +
      `; peak ${peak.toFixed(0)} MiB` +
      (cdp
        ? `; held after GC, MiB: ${Math.min(...retained).toFixed(1)} to ${Math.max(...retained).toFixed(1)}`
        : ""),
  );

  // The file is the size asked for, arrived intact and was deleted; every sample was taken, in order,
  // through both halves; the processes were found.
  expect(result).toEqual({
    progress: Math.ceil(body / (16 * MiB)),
    listed: 1,
    received: SIZE,
    mismatchAt: -1,
    requestId: expect.any(String),
    removed: true,
  });
  expect(samples.map((s) => s.at)).toEqual(
    Array.from(
      { length: Math.floor((body + SIZE) / SAMPLE_EVERY) },
      (_, i) => (i + 1) * SAMPLE_EVERY,
    ),
  );
  expect(samples.every((s) => s.processes >= 2)).toBe(true);

  expect(cdp).toBeDefined();
  expect(Math.max(...retained) - Math.min(...retained)).toBeLessThan(32);
});
