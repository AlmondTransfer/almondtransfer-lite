// What the browser tests of the app share: files to send, browsers that keep what they save, and what a
// page sent, held back or asked.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  type BrowserContext,
  type BrowserType,
  type Dialog,
  type Page,
  type Request,
} from "@playwright/test";

export const BASE = "http://127.0.0.1:4173";
export const bucketOrigin = new URL(
  process.env["S3_ENDPOINT"] ?? "http://missing",
).origin;
export const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

/** Files on disk to send: a folder with subfolders, and two loose files. */
export function makeFiles(marker = "m") {
  const root = mkdtempSync(join(tmpdir(), "almond-app-"));
  const files: Record<string, Buffer> = {};
  const write = (path: string, text: string, repeat: number) => {
    const bytes = Buffer.from(text.repeat(repeat));
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), bytes);
    files[path] = bytes;
  };
  write(`Folder-${marker}/Sub/a-${marker}.txt`, `content-${marker} a `, 2000);
  write(`Folder-${marker}/Sub/b.txt`, `content-${marker} b `, 3000);
  write(`Folder-${marker}/c.txt`, `content-${marker} c `, 10);
  write(`one-${marker}.pdf`, `content-${marker} one `, 5000);
  write(`two-${marker}.txt`, `content-${marker} two `, 700);
  return { root, files, path: (name: string) => join(root, name) };
}

/** The browser of someone who downloads, with storage that keeps files (WebKit needs a profile for it). */
export async function requesterBrowser(
  browserType: BrowserType<object>,
  options: { picker?: boolean; ignoreHTTPSErrors?: boolean } = {},
) {
  const profile = mkdtempSync(join(tmpdir(), "almond-profile-"));
  const context = await browserType.launchPersistentContext(profile, {
    baseURL: BASE,
    acceptDownloads: true,
    ignoreHTTPSErrors: options.ignoreHTTPSErrors ?? false,
  });
  if (!options.picker)
    await context.addInitScript(() => {
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
  return {
    context,
    close: async () => {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** The names, sizes and SHA-256 of a .zip's files, read by Python's zipfile, which also checks the CRCs. */
export function readZip(path: string): Record<string, string> {
  const result = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      [
        "import sys, json, zipfile, hashlib",
        "z = zipfile.ZipFile(sys.argv[1])",
        "assert z.testzip() is None",
        "print(json.dumps({i.filename: hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()}))",
      ].join("\n"),
      path,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`zipfile: ${result.stderr}`);
  return JSON.parse(result.stdout) as Record<string, string>;
}

/**
 * Whether leaving the page, for How it works, asks first. The question is answered "stay", so the page
 * stays; with no question, it leaves. Not by closing it: WebKit here never closes a page whose question
 * was once answered "stay".
 */
export async function asksToLeave(page: Page): Promise<boolean> {
  const seen = { asked: false };
  const answer = (dialog: Dialog) => {
    seen.asked = dialog.type() === "beforeunload";
    void dialog.dismiss();
  };
  page.on("dialog", answer);
  const from = page.url();
  await page.evaluate(() => {
    setTimeout(() => {
      location.href = "/how";
    }, 0);
  });
  await expect
    .poll(() => seen.asked || new URL(page.url()).pathname === "/how")
    .toBe(true);
  page.off("dialog", answer);
  if (seen.asked) expect(page.url()).toBe(from);
  return seen.asked;
}

/** Holds back the page's requests to the bucket until `go` is called. `asked` says one was made. */
export async function holdBucket(page: Page) {
  let go = () => {};
  const held = new Promise<void>((resolve) => {
    go = resolve;
  });
  const state = { asked: false, go };
  await page.route(`${bucketOrigin}/**`, async (route) => {
    state.asked = true;
    await held;
    await route.continue();
  });
  return state;
}

/** Every request a context makes: address, headers and body. */
export function recordAll(context: BrowserContext) {
  const seen: string[] = [];
  context.on("request", (request: Request) => {
    seen.push(
      request.url(),
      JSON.stringify(request.headers()),
      request.postDataBuffer()?.toString("latin1") ?? "",
    );
  });
  return seen;
}
