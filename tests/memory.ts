// Memory of a browser under test, for the 5 GiB tests (tests/browser/large.spec.ts and
// tests/deployed/large.spec.ts): the resident memory of every process of this engine's installs (headless
// Chromium runs a separate "headless shell" build), and the lowest point of it in each window of bytes
// processed. Engines free garbage late, Firefox in large swings, so peaks say little, but anything kept
// raises the floor.
import { execFileSync } from "node:child_process";
import { expect, type Browser } from "@playwright/test";

const MiB = 2 ** 20;

export interface Sample {
  at: number;
  rss: number;
  processes: number;
  retained: number | null;
}

/** Measures the resident memory, in MiB, of all processes of `browser`'s engine. */
export function browserMemory(
  browser: Browser,
  browserName: string,
): () => { rss: number; processes: number } {
  const cache = /^(.*)[\\/](?:chromium|firefox|webkit)-\d+[\\/]/.exec(
    browser.browserType().executablePath(),
  )?.[1];
  expect(cache).toBeTruthy();
  const family =
    browserName === "chromium" ? "chromium(?:_headless_shell)?" : browserName;
  const install = new RegExp(
    `${(cache ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\\\/]${family}-\\d+[\\\\/]`,
  );
  return () => {
    const out = execFileSync("ps", ["-A", "-ww", "-o", "rss=,args="], {
      encoding: "utf8",
      maxBuffer: 64 * MiB,
    });
    let kib = 0;
    let processes = 0;
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (match?.[2] !== undefined && install.test(match[2])) {
        kib += Number(match[1]);
        processes++;
      }
    }
    return { rss: kib / 1024, processes };
  };
}

/** The lowest resident memory among the samples taken after `from` bytes and up to `to`. */
export const floor = (samples: Sample[], from: number, to: number): number =>
  Math.min(
    ...samples.filter((s) => s.at > from && s.at <= to).map((s) => s.rss),
  );
