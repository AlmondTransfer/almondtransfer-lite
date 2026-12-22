// The app itself, in each engine: ask for files, send files and a folder, download them, delete them.
// Downloads are saved as the app saves them where there is no save dialog: to the browser's storage, then
// to its downloads (save.ts). That storage needs a persistent profile in WebKit, so the requester's
// browser is one here. Chromium's save dialog cannot be shown by a test: its test replaces the dialog
// with a file in the same storage, and everything after the dialog is the app's own.
//
// Seen failing on 2026-12-18, each in all three engines unless named:
// - "a substituted key": with openRequest (client) returning the request when its note fails to open.
// - "neither link's secret": with main.ts sending the address's fragment to /api/ping; and, separately,
//   with send.ts sending each file's name to /api/ping.
// - "a download that fails its check": with save.ts keeping the partial file when the stream fails.
// - "the save dialog" (Chromium): with the stream cancelled instead of written to the chosen file.
// - "ask, send files…": with main.ts leaving the link's key in the address bar (its first check).
// - "a question stays open": with inbox.ts drawing the list again while a question is open.
// - "a browser that cannot write": with save.ts not checking for createWritable.
// - "a file or folder chosen again": with send.ts adding every chosen file, as before.
// - "the links page": with Share sending the inbox link; and, separately, with the Share button shown
//   where there is no share sheet.
// - "marked unverified": with the explanation always shown.
// - "the QR code": with ask.ts drawing the inbox link instead of the link to share.
// - "while sending": with send.ts and the client as before, "Encrypting" and "Uploading" by the bytes
//   encrypted (the positive control failed: no "Sending"); with the first step called "Encrypting"; and
//   with each row one part ahead of what had arrived.
// - "report abuse": with report.ts adding the link's key to the report (the server refused the extra
//   field, so no thanks were shown); and with reporting.ts not refusing inbox links (the refusal
//   changed). On 2026-12-18, with report.ts not checking what happened is at least 15 characters.
// - "a password" (2026-12-18): with the inbox page sending what was typed to /api/ping (found in a
//   recorded address); with store.ts treating a password inbox as openable from its secret alone (no
//   question asked); and with the links page showing the password at first.
// - "a password shorter than 12 characters": with ask.ts taking any password (the client refused it,
//   so nothing was sent, but the box was not focused); and with the client's check removed as well
//   (the request was made).
// - "a long page's title" (2026-12-18): with the green pane's middle centred, as before (the title was
//   far below the first screen).
// - "a window that refuses the browser's storage" (2026-12-19, WebKit): with save.ts checking for space
//   before opening the storage (the message was the one about space).
// - "the page asks before it is left" (2026-12-19, Chromium): with leave.ts not cancelling the leave; with
//   the links page never letting go, and, separately, letting go without the password; with the send page holding with no file chosen, and, separately, not
//   holding once one is; with the send page still holding after Sent; and with the inbox not letting go
//   after a download, and, separately, not holding during one.
// - "the first page" (2026-12-19, Chromium): with the chosen options' words in lime, and, separately,
//   the main button's arrow; with the promises in two columns (read across), and, separately, in two
//   on a phone only; with the kept time in short words ("10 min"); with View source opening in the same tab; with
//   its rel saying "opener"; with the phone's mark under 44 pixels wide; and with no View source in the
//   footer.
// - "the links page says what was chosen" (2026-12-19, Chromium): with the summary leaving out the
//   password, and, separately, saying "1 downloads".
// - "the first page", what is chosen at first (2026-12-19, Chromium): with the largest of each chosen,
//   as before; and with the kept time starting at the largest while 1 day is chosen.
// - "turns its own text around" (2026-12-21): with the inbox showing names as they were sent, as before.
// - "the save dialog" (2026-12-21): with a place that cannot be written left to fail as a download does.
// - "the page asks before it is left" (2026-12-21): with copying taken as done when it was asked for.
// - "a wrong inbox link" (2026-12-21): with inbox.ts saving the link before it had opened the inbox, as
//   before: the inbox's own secret was replaced, and its files could not be opened again.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  test,
  type BrowserContext,
  type BrowserType,
  type Dialog,
  type Page,
  type Request,
} from "@playwright/test";
import {
  fromBase64url,
  passwordRoot,
  requesterKeys,
  toBase64url,
} from "../../packages/crypto/src/index.ts";
import { encodeQr } from "../../packages/web/src/qr.ts";

const BASE = "http://127.0.0.1:4173";
const bucketOrigin = new URL(process.env["S3_ENDPOINT"] ?? "http://missing")
  .origin;
const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

/** Files on disk to send: a folder with subfolders, and two loose files. */
function makeFiles(marker = "m") {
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

/** The requester's browser, with storage that keeps files (WebKit needs a profile for it). */
async function requesterBrowser(
  browserType: BrowserType<object>,
  options: { picker?: boolean } = {},
) {
  const profile = mkdtempSync(join(tmpdir(), "almond-profile-"));
  const context = await browserType.launchPersistentContext(profile, {
    baseURL: BASE,
    acceptDownloads: true,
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

async function ask(page: Page) {
  await page.goto("/");
  await page.locator("button.ask").click();
  const share = await page.locator("#share-link").textContent();
  const inbox = await page.locator("#inbox-link").textContent();
  if (!share || !inbox) throw new Error("no links");
  expect(share).toMatch(/^http:\/\/127\.0\.0\.1:4173\/r\/[\w-]{22}#[\w-]{43}$/);
  expect(inbox).toMatch(/^http:\/\/127\.0\.0\.1:4173\/o\/[\w-]{22}#[\w-]{43}$/);
  return { share, inbox, id: new URL(share).pathname.slice(3) };
}

async function send(
  page: Page,
  choose: { folder?: string; files?: string[] },
  count: number,
) {
  await expect(page.locator(".drop")).toBeVisible();
  if (choose.folder)
    await page.locator("input[webkitdirectory]").setInputFiles(choose.folder);
  if (choose.files)
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles(choose.files);
  const button = page.locator("button.send");
  await expect(button).toHaveText(
    `Encrypt and send ${String(count)} file${count === 1 ? "" : "s"}`,
  );
  await button.click();
  await expect(page.locator(".sent-title")).toHaveText("Sent.", {
    timeout: 30_000,
  });
}

/** The names, sizes and SHA-256 of a .zip's files, read by Python's zipfile, which also checks the CRCs. */
function readZip(path: string): Record<string, string> {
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

async function download(page: Page, row: number, label: string) {
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".dlv").nth(row).getByRole("button", { name: label }).click(),
  ]);
  const path = await saved.path();
  return { name: saved.suggestedFilename(), path, bytes: readFileSync(path) };
}

test("ask, send files and a folder, download them, delete them", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.context.newPage();
    const { share, inbox, id } = await ask(page);

    const sending = await sender.newPage();
    await sending.goto(share);
    expect(sending.url()).toBe(`${BASE}/r/${id}`); // the key is gone from the address bar
    await expect(sending.locator(".request-warn")).toContainText(
      "We don't know who they are",
    );
    await send(
      sending,
      { folder: disk.path("Folder-m"), files: [disk.path("one-m.pdf")] },
      4,
    );
    await sending.locator("button.more").click();
    await send(sending, { files: [disk.path("two-m.txt")] }, 1);

    // On the browser that asked, the inbox opens without its link.
    await page.goto(`/o/${id}`);
    const rows = page.locator(".dlv");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator(".dlv-name")).toHaveText("two-m.txt"); // newest first
    await expect(rows.nth(1).locator(".dlv-name")).toHaveText("4 files");

    const single = await download(page, 0, "Download");
    expect(single.name).toBe("two-m.txt");
    expect(sha256(single.bytes)).toBe(
      sha256(disk.files["two-m.txt"] ?? Buffer.alloc(0)),
    );
    await expect(rows.nth(0).locator(".dlv-progress")).toContainText("Ready.");

    const zip = await download(page, 1, "Download all");
    expect(zip.name).toMatch(/^files \d{4}-\d\d-\d\d \d\d\.\d\d\.zip$/);
    const expected = Object.fromEntries(
      [
        "Folder-m/Sub/a-m.txt",
        "Folder-m/Sub/b.txt",
        "Folder-m/c.txt",
        "one-m.pdf",
      ].map((path) => [path, sha256(disk.files[path] ?? Buffer.alloc(0))]),
    );
    expect(readZip(zip.path)).toEqual(expected);

    await rows
      .nth(0)
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await rows.nth(0).getByRole("button", { name: "Delete this file" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0).locator(".dlv-name")).toHaveText("4 files");

    await page.getByRole("button", { name: "Stop accepting files" }).click();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.locator(".status-off")).toHaveText("Not accepting files");
    await sending.goto(share);
    await expect(sending.locator("h1")).toHaveText("This request is closed");

    await page.getByRole("button", { name: "Delete everything now" }).click();
    await page
      .getByRole("button", { name: "Delete everything", exact: true })
      .click();
    await expect(page.locator("h1")).toHaveText("Everything is deleted");
    await page.goto(inbox);
    await expect(page.locator("h1")).toHaveText("This inbox is gone");
    expect(new URL(page.url()).hash).toBe("");
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a substituted key: the send page refuses before sending anything", async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: BASE });
  try {
    const page = await context.newPage();
    const real = await ask(page);
    const other = await ask(page);
    const otherRecipient = (
      (await (await page.request.get(`/api/requests/${other.id}`)).json()) as {
        recipient: string;
      }
    ).recipient;

    const sent: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() !== "GET" ||
        new URL(request.url()).origin === bucketOrigin
      )
        sent.push(`${request.method()} ${request.url()}`);
    });
    await page.route(`**/api/requests/${real.id}`, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { recipient: string };
      expect(body.recipient).not.toBe(otherRecipient); // the substitution is a real change
      await route.fulfill({
        response,
        json: { ...body, recipient: otherRecipient },
      });
    });
    await page.goto(real.share);
    await expect(page.locator("h1")).toHaveText("This link doesn't work");
    await expect(page.locator(".drop")).toHaveCount(0);
    expect(sent).toEqual([]);

    // Positive control: without the substitution, the same link opens.
    await page.unroute(`**/api/requests/${real.id}`);
    await page.goto(real.share);
    await expect(page.locator(".drop")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("neither link's secret, nor a file's name, folder or content, reaches the server", async ({
  browser,
  playwright,
  browserName,
}) => {
  const marker = "Zq7marker";
  const disk = makeFiles(marker);
  const recorded: { url: string; headers: string; body: Buffer }[] = [];
  const pending: Promise<void>[] = [];
  const record = (context: BrowserContext) => {
    context.on("request", (request: Request) => {
      const entry = {
        url: request.url(),
        headers: JSON.stringify(request.headers()),
        body: request.postDataBuffer() ?? Buffer.alloc(0),
      };
      recorded.push(entry);
      // Only requests that leave the browser; blob: ones (the saved file) never do. WebKit never reports
      // all of a page load's headers: page loads keep the ones it reports first.
      if (!/^https?:/.test(entry.url) || request.resourceType() === "document")
        return;
      // All the headers sent, once known; a request cut short by the end of the test keeps its first ones.
      pending.push(
        request.allHeaders().then(
          (headers) => {
            entry.headers = JSON.stringify(headers);
          },
          () => undefined,
        ),
      );
    });
  };
  const asker = await browser.newContext({ baseURL: BASE });
  const sender = await browser.newContext({ baseURL: BASE });
  const requester = await requesterBrowser(playwright[browserName]);
  record(asker);
  record(sender);
  record(requester.context);
  try {
    const { share, inbox } = await ask(await asker.newPage());
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { folder: disk.path(`Folder-${marker}`) }, 3);

    // Another browser, with the inbox link only.
    const page = await requester.context.newPage();
    await page.goto(inbox);
    await expect(page.locator(".dlv")).toHaveCount(1);
    await download(page, 0, "Download all");
    await Promise.all(pending);

    const secret = new URL(inbox).hash.slice(1);
    const { identity, ownerToken, linkKey } = requesterKeys(
      fromBase64url(secret, 32),
    );
    const secrets = {
      secret,
      identity,
      identityBody: identity.slice("AGE-SECRET-KEY-PQ-1".length, -6),
      linkKey: toBase64url(linkKey),
      linkFragment: new URL(share).hash.slice(1),
    };
    const files = {
      name: `a-${marker}`,
      folder: `Folder-${marker}`,
      content: `content-${marker}`,
    };
    const found = (needle: string) =>
      recorded
        .filter(({ url, headers, body }) =>
          `${url}\n${headers}\n${body.toString("latin1")}`.includes(needle),
        )
        .map(({ url }) => url);
    for (const [what, value] of Object.entries({ ...secrets, ...files }))
      expect(found(value), `${what} reached the server`).toEqual([]);

    // Positive controls: the recording holds the owner token, the uploads' bodies and the download.
    expect(found(toBase64url(ownerToken)).length).toBeGreaterThan(0);
    const uploaded = recorded
      .filter(({ url }) => new URL(url).origin === bucketOrigin)
      .reduce((sum, { body }) => sum + body.length, 0);
    const sizes = Object.entries(disk.files)
      .filter(([path]) => path.startsWith(`Folder-${marker}/`))
      .reduce((sum, [, bytes]) => sum + bytes.length, 0);
    expect(uploaded).toBeGreaterThan(sizes);
    expect(recorded.some(({ url }) => url.includes("/download"))).toBe(true);
    expect(secrets.secret).not.toBe(secrets.linkFragment);
  } finally {
    await asker.close();
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

/**
 * The files the app's saves have left in the browser's storage. WebKit keeps that storage between test
 * runs, even with a new profile, so tests count the files that appear while they run.
 */
const inStorage = (page: Page) =>
  page.evaluate(async () => {
    const names: string[] = [];
    try {
      const root = await navigator.storage.getDirectory();
      for await (const name of (await root.getDirectoryHandle("saving")).keys())
        names.push(name);
    } catch {
      // No saves yet.
    }
    return names;
  });
const added = (before: readonly string[], after: readonly string[]) =>
  after.filter((name) => !before.includes(name));

test("a download that fails its check is not saved, and nothing of it is kept", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.context.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);

    await page.goto(`/o/${id}`);
    const before = await inStorage(page);
    const downloads: string[] = [];
    page.on("download", (saved) => downloads.push(saved.suggestedFilename()));
    await page.route(`${bucketOrigin}/**`, async (route) => {
      const response = await route.fetch();
      const body = await response.body();
      body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 1; // one bit, in the last chunk
      await route.fulfill({ response, body });
    });
    const row = page.locator(".dlv").nth(0);
    await row.getByRole("button", { name: "Download" }).click();
    await expect(row.locator(".dlv-progress")).toContainText(
      "The download stopped",
    );
    expect(added(before, await inStorage(page))).toEqual([]);
    expect(downloads).toEqual([]);

    // Positive control: the same download, untouched, is saved, and leaves its file in storage.
    await page.unroute(`${bucketOrigin}/**`);
    const saved = await download(page, 0, "Download");
    expect(sha256(saved.bytes)).toBe(
      sha256(disk.files["one-m.pdf"] ?? Buffer.alloc(0)),
    );
    expect(added(before, await inStorage(page))).toHaveLength(1);
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("the save dialog: the file is written where the dialog says", async ({
  browser,
  playwright,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "only Chromium has a save dialog for pages",
  );
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName], {
    picker: true,
  });
  const sender = await browser.newContext({ baseURL: BASE });
  // The dialog, replaced: it answers with a file in the page's own storage, as a real one would answer
  // with a file on disk.
  await requester.context.addInitScript(() => {
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker =
      async (options: { suggestedName: string }) =>
        (await navigator.storage.getDirectory()).getFileHandle(
          `picked ${options.suggestedName}`,
          { create: true },
        );
  });
  try {
    const page = await requester.context.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);
    await page.goto(`/o/${id}`);
    const before = await inStorage(page);
    const row = page.locator(".dlv").nth(0);
    await row.getByRole("button", { name: "Download" }).click();
    await expect(row.locator(".dlv-progress")).toHaveText("Saved.");
    const written = await page.evaluate(async () => {
      const file = await (
        await (
          await navigator.storage.getDirectory()
        ).getFileHandle("picked one-m.pdf")
      ).getFile();
      const hash = await crypto.subtle.digest(
        "SHA-256",
        await file.arrayBuffer(),
      );
      return Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    });
    expect(written).toBe(sha256(disk.files["one-m.pdf"] ?? Buffer.alloc(0)));
    // Straight to the chosen file, not through the app's storage.
    expect(added(before, await inStorage(page))).toEqual([]);

    // A place that cannot be written: the page says so, and the download stops.
    await page.evaluate(() => {
      (
        window as unknown as { showSaveFilePicker: unknown }
      ).showSaveFilePicker = () =>
        Promise.resolve({
          createWritable: () =>
            Promise.reject(new DOMException("", "NotAllowedError")),
        });
    });
    await row.getByRole("button", { name: "Download" }).click();
    await expect(row.locator(".dlv-progress")).toContainText(
      "This browser can't save files here.",
    );
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a name that turns its own text around is shown and saved as what it is", async ({
  browser,
  playwright,
  browserName,
}) => {
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.context.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    const choose = sending.locator("input[type=file]:not([webkitdirectory])");
    // Shown as it is, this reads "invoice exe.pdf".
    const name = "invoice \u202efdp.exe";
    const one = { name, mimeType: "", buffer: Buffer.from("MZ") };
    await choose.setInputFiles(one);
    await sending.locator("button.send").click();
    await expect(sending.locator(".sent-title")).toHaveText("Sent.");
    await sending.locator("button.more").click();
    await choose.setInputFiles([one, { ...one, name: "two.txt" }]);
    await sending.locator("button.send").click();
    await expect(sending.locator(".sent-title")).toHaveText("Sent.");

    await page.goto(`/o/${id}`);
    const rows = page.locator(".dlv");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1).locator(".dlv-name")).toHaveText(
      "invoice _fdp.exe",
    );
    await expect(rows.nth(1).locator(".badge")).toHaveText("EXE");
    await rows.nth(0).locator("summary").click();
    await expect(rows.nth(0).locator(".tree .name")).toHaveText([
      "invoice _fdp.exe",
      "two.txt",
    ]);
    expect((await download(page, 1, "Download")).name).toBe("invoice _fdp.exe");
    const zip = await download(page, 0, "Download all");
    expect(Object.keys(readZip(zip.path)).sort()).toEqual([
      "invoice _fdp.exe",
      "two.txt",
    ]);
    expect(await page.locator("main").textContent()).not.toContain("\u202e");
  } finally {
    await sender.close();
    await requester.close();
  }
});

test("a question stays open while the inbox refreshes, and the inbox catches up once it is answered", async ({
  browser,
}) => {
  const disk = makeFiles();
  const requester = await browser.newContext({ baseURL: BASE });
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);

    await page.goto(`/o/${id}`);
    await expect(page.locator(".dlv")).toHaveCount(1);
    await page.getByRole("button", { name: "Delete everything now" }).click();
    await page.locator(".dlv").getByRole("button", { name: "Delete" }).click();
    const everything = page.getByText("Delete every file now?");
    const thisFile = page.getByRole("button", { name: "Delete this file" });
    await expect(everything).toBeVisible();
    await expect(thisFile).toBeVisible();

    // A file arrives, and the page refreshes: it fetched the list, and both questions are still open.
    await sending.locator("button.more").click();
    await send(sending, { files: [disk.path("two-m.txt")] }, 1);
    const listed = page.waitForResponse(`**/api/requests/${id}/list`);
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect((await listed).status()).toBe(200);
    await expect(everything).toBeVisible();
    await expect(thisFile).toBeVisible();
    await expect(page.locator(".dlv")).toHaveCount(1);

    // Answering one leaves the other open; answering both shows the new file.
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(thisFile).toBeVisible();
    await page.getByRole("button", { name: "Keep" }).click();
    await expect(page.locator(".dlv")).toHaveCount(2);
    await expect(everything).toBeHidden();
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a download shows its progress as a bar, then a button that saves it again", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.context.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);
    await page.goto(`/o/${id}`);
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as { seen?: string[] }).seen = seen;
      new MutationObserver((changes) => {
        for (const change of changes)
          if (change.target instanceof Element)
            seen.push(change.target.getAttribute("aria-valuenow") ?? "");
      }).observe(document.body, {
        subtree: true,
        attributeFilter: ["aria-valuenow"],
      });
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`${bucketOrigin}/**`, async (route) => {
      await held;
      await route.continue();
    });
    const row = page.locator(".dlv").nth(0);
    const bar = row.getByRole("progressbar", { name: "Download" });
    const [saved] = await Promise.all([
      page.waitForEvent("download"),
      (async () => {
        await row.getByRole("button", { name: "Download" }).click();
        await expect(bar).toBeVisible();
        await expect(bar).toHaveAttribute("aria-valuenow", "0");
        await expect(row.locator(".dl b")).toHaveText("Downloading 0%");
        release();
      })(),
    ]);
    const want = sha256(disk.files["one-m.pdf"] ?? Buffer.alloc(0));
    expect(sha256(readFileSync(await saved.path()))).toBe(want);
    await expect(row.locator(".dlv-progress")).toContainText("Ready.");
    await expect(bar).toBeHidden();
    const seen = await page.evaluate(
      () => (window as { seen?: string[] }).seen ?? [],
    );
    expect(seen.at(-1)).toBe("100");
    expect(seen.map(Number)).toEqual(
      [...seen.map(Number)].sort((a, b) => a - b),
    );

    const [again] = await Promise.all([
      page.waitForEvent("download"),
      row.getByRole("link", { name: "Save file" }).click(),
    ]);
    expect(again.suggestedFilename()).toBe("one-m.pdf");
    expect(sha256(readFileSync(await again.path()))).toBe(want);
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a browser that cannot write to its storage is told to update, and downloads nothing", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName]);
  await requester.context.addInitScript(() => {
    const proto = FileSystemFileHandle.prototype as {
      createWritable?: unknown;
    };
    (window as { kept?: unknown }).kept = proto.createWritable;
    delete proto.createWritable;
  });
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.context.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);
    await page.goto(`/o/${id}`);
    expect(
      await page.evaluate(
        () =>
          typeof FileSystemFileHandle === "function" &&
          !("createWritable" in FileSystemFileHandle.prototype),
      ),
    ).toBe(true);
    const fromBucket: string[] = [];
    const downloads: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith(bucketOrigin))
        fromBucket.push(request.url());
    });
    page.on("download", (saved) => downloads.push(saved.suggestedFilename()));
    const row = page.locator(".dlv").nth(0);
    await row.getByRole("button", { name: "Download" }).click();
    await expect(row.locator(".dl-error")).toHaveText(
      "This browser can't save files. Update it, or use another browser or a computer.",
    );
    expect(fromBucket).toEqual([]);
    expect(downloads).toEqual([]);

    // Positive control: given its method back, the same page downloads the file from the bucket.
    await page.evaluate(() => {
      (
        FileSystemFileHandle.prototype as { createWritable?: unknown }
      ).createWritable = (window as { kept?: unknown }).kept;
    });
    const saved = await download(page, 0, "Download");
    expect(sha256(saved.bytes)).toBe(
      sha256(disk.files["one-m.pdf"] ?? Buffer.alloc(0)),
    );
    expect(fromBucket.length).toBeGreaterThan(0);
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a window that refuses the browser's storage, as Safari's private windows do, says to use a normal one, and downloads nothing", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  // The private window: WebKit's refuses its storage, as Safari's private windows do. The other engines'
  // allow it, so there it is refused as WebKit refuses it. Each says it is short of space as well, so the
  // refusal must be found first. Chromium's save dialog is taken away, as for every requester here.
  const privateWindow = await browser.newContext({ baseURL: BASE });
  await privateWindow.addInitScript((refuse) => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    navigator.storage.estimate = () => Promise.resolve({ quota: 1, usage: 0 });
    if (refuse)
      navigator.storage.getDirectory = () =>
        Promise.reject(new DOMException("refused", "UnknownError"));
  }, browserName !== "webkit");
  try {
    const page = await requester.context.newPage();
    const { share, inbox, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);

    const opened = await privateWindow.newPage();
    await opened.goto(inbox);
    expect(
      await opened.evaluate(() =>
        navigator.storage.getDirectory().then(
          () => "opened",
          (error: unknown) => (error as DOMException).name,
        ),
      ),
    ).toBe("UnknownError");
    const fromBucket: string[] = [];
    const downloads: string[] = [];
    opened.on("request", (request) => {
      if (request.url().startsWith(bucketOrigin))
        fromBucket.push(request.url());
    });
    opened.on("download", (saved) => downloads.push(saved.suggestedFilename()));
    const row = opened.locator(".dlv").nth(0);
    await row.getByRole("button", { name: "Download" }).click();
    await expect(row.locator(".dl-error")).toHaveText(
      "Downloads don't work in this window. If it's a private window, open your inbox link in a normal one.",
    );
    expect(fromBucket).toEqual([]);
    expect(downloads).toEqual([]);

    // Positive control: in a normal window, the same inbox downloads the same file from the bucket.
    await page.goto(`/o/${id}`);
    const saved = await download(page, 0, "Download");
    expect(sha256(saved.bytes)).toBe(
      sha256(disk.files["one-m.pdf"] ?? Buffer.alloc(0)),
    );
  } finally {
    await privateWindow.close();
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

/**
 * Whether leaving the page, for How it works, asks first. The question is answered "stay", so the page
 * stays; with no question, it leaves. Not by closing it: WebKit here never closes a page whose question
 * was once answered "stay".
 */
async function asksToLeave(page: Page): Promise<boolean> {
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
async function holdBucket(page: Page) {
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

test("the page asks before it is left while leaving would lose something, and only then", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    // A real Chromium lets a click copy; the one that runs tests has to be told to.
    if (browserName === "chromium")
      await requester.context.grantPermissions(["clipboard-write"]);
    // The links page, until the inbox link is copied.
    const links = await requester.context.newPage();
    const { share, id } = await ask(links);
    expect(await asksToLeave(links)).toBe(true);
    await links.getByRole("button", { name: "Copy link to share" }).click();
    expect(await asksToLeave(links)).toBe(true);
    // A browser that refuses to copy has not copied it: the page still asks.
    await links.evaluate(() => {
      const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = (text) => {
        navigator.clipboard.writeText = writeText;
        return Promise.reject(new Error(`refused ${String(text.length)}`));
      };
    });
    await links.getByRole("button", { name: "Copy inbox link" }).click();
    expect(await asksToLeave(links)).toBe(true);
    await links.getByRole("button", { name: "Copy inbox link" }).click();
    await expect.poll(() => asksToLeave(links)).toBe(false); // once it is copied

    // With a password, until the password is copied too.
    const locked = await requester.context.newPage();
    await locked.goto("/");
    await locked.locator("#password-on").check();
    await locked.locator("button.ask").click();
    await expect(locked.locator("#inbox-password")).toBeAttached();
    await locked.getByRole("button", { name: "Copy inbox link" }).click();
    expect(await asksToLeave(locked)).toBe(true);
    await locked.getByRole("button", { name: "Copy password" }).click();
    await expect.poll(() => asksToLeave(locked)).toBe(false);

    // The send page, once a file is chosen; not once it is taken out again.
    const choosing = await sender.newPage();
    await choosing.goto(share);
    await choosing
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles(disk.path("one-m.pdf"));
    await expect(choosing.locator("button.send")).toHaveText(
      "Encrypt and send 1 file",
    );
    expect(await asksToLeave(choosing)).toBe(true);
    await choosing.getByRole("button", { name: "Remove one-m.pdf" }).click();
    await expect(choosing.locator("button.send")).toHaveText(
      "Encrypt and send",
    );
    expect(await asksToLeave(choosing)).toBe(false);

    // The send page while sending, and not once it says Sent.
    const sending = await sender.newPage();
    await sending.goto(share);
    const upload = await holdBucket(sending);
    await sending
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles(disk.path("one-m.pdf"));
    await sending.locator("button.send").click();
    await expect.poll(() => upload.asked).toBe(true);
    expect(await asksToLeave(sending)).toBe(true);
    upload.go();
    await expect(sending.locator(".sent-title")).toHaveText("Sent.", {
      timeout: 30_000,
    });
    expect(await asksToLeave(sending)).toBe(false);

    // The inbox while a download runs, and not once it is done.
    const inbox = await requester.context.newPage();
    await inbox.goto(`/o/${id}`);
    const fetching = await holdBucket(inbox);
    const row = inbox.locator(".dlv").nth(0);
    await row.getByRole("button", { name: "Download" }).click();
    await expect.poll(() => fetching.asked).toBe(true);
    expect(await asksToLeave(inbox)).toBe(true);
    fetching.go();
    await expect(row.locator(".dlv-progress")).toContainText("Ready.");
    expect(await asksToLeave(inbox)).toBe(false);
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a file or folder chosen again is listed once, and the page says so", async ({
  browser,
}) => {
  const disk = makeFiles();
  const requester = await browser.newContext({ baseURL: BASE });
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.newPage();
    const { share } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    const files = sending.locator("input[type=file]:not([webkitdirectory])");
    const folder = sending.locator("input[webkitdirectory]");
    const button = sending.locator("button.send");
    await files.setInputFiles([disk.path("one-m.pdf")]);
    await expect(button).toHaveText("Encrypt and send 1 file");
    await files.setInputFiles([disk.path("one-m.pdf"), disk.path("two-m.txt")]);
    await expect(button).toHaveText("Encrypt and send 2 files");
    await expect(
      sending.getByText("That file is already in the list."),
    ).toBeVisible();
    await folder.setInputFiles(disk.path("Folder-m"));
    await expect(button).toHaveText("Encrypt and send 5 files");
    await folder.setInputFiles(disk.path("Folder-m"));
    await expect(
      sending.getByText("3 files are already in the list."),
    ).toBeVisible();
    await expect(button).toHaveText("Encrypt and send 5 files");
    await expect(sending.locator("li.item")).toHaveCount(3);
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("every sending is marked unverified, and says why on hover or focus", async ({
  browser,
}) => {
  const disk = makeFiles();
  const requester = await browser.newContext({ baseURL: BASE });
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.newPage();
    const { share, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("one-m.pdf")] }, 1);
    await sending.locator("button.more").click();
    await send(sending, { folder: disk.path("Folder-m") }, 3);

    await page.goto(`/o/${id}`);
    const rows = page.locator(".dlv");
    await expect(rows).toHaveCount(2);
    const tags = page.locator(".dlv-title .unverified");
    await expect(tags).toHaveCount(2);
    const why =
      "Anyone with your link can send files. Open only what you expect.";
    const tip = tags.nth(0).locator(".tip");
    await expect(tip).toHaveText(why);
    const width = async () => (await tip.boundingBox())?.width ?? 0;
    expect(await width()).toBeLessThanOrEqual(1);
    await tags.nth(0).focus();
    expect(await width()).toBeGreaterThan(100);
    await tags.nth(0).blur();
    await tags.nth(1).hover();
    expect(
      (await tags.nth(1).locator(".tip").boundingBox())?.width,
    ).toBeGreaterThan(100);
    await expect(page.getByText(why).nth(1)).toBeAttached();
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("the first page: six promises one under another; lime only on the wordmark and the badge; View source opens the code", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width: 1440, height: 900 },
  });
  // GitHub, answered here: the test checks where the link goes, not GitHub.
  await context.route("https://github.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>code</title>" }),
  );
  try {
    const page = await context.newPage();
    await page.goto("/");
    const titles = page.locator(".zero dt");
    await expect(titles).toHaveText([
      "Zero knowledge",
      "Zero login",
      "Zero tracking",
      "Zero installs",
      "Zero leftovers",
      "Zero cost",
    ]);
    /** The promises are one under another, in order: one left edge, six rows going down. */
    const oneUnderAnother = async () => {
      const corners = await titles.evaluateAll((all) =>
        all.map((title) => {
          const box = title.getBoundingClientRect();
          return [Math.round(box.left), Math.round(box.top)] as const;
        }),
      );
      expect(new Set(corners.map(([left]) => left)).size).toBe(1);
      const tops = corners.map(([, top]) => top);
      expect(tops).toEqual([...tops].sort((a, b) => a - b));
      expect(new Set(tops).size).toBe(6);
    };
    await oneUnderAnother();

    // What is chosen at first (D64), and the kept time it gives.
    for (const [legend, choice] of [
      ["Link works for", "1 day"],
      ["Files allowed", "25"],
      ["Total size limit", "1 GB"],
      ["Downloads allowed", "3"],
    ] as const)
      await expect(
        page
          .locator("fieldset", { hasText: legend })
          .locator("input:checked + label"),
      ).toHaveText(choice);
    await expect(
      page.locator("fieldset", { hasText: "Link works for" }).locator(".hint"),
    ).toHaveText("Files are kept for 1 day after they arrive.");

    // Lime only on the wordmark and the badge, pseudo-elements and icons included.
    const lime = await page.evaluate(() => {
      const found: string[] = [];
      for (const element of document.querySelectorAll("body *"))
        for (const pseudo of [null, "::before", "::after"]) {
          const style = getComputedStyle(element, pseudo);
          if (pseudo !== null && style.content === "none") continue;
          const colours = [
            style.color,
            style.backgroundColor,
            style.borderTopColor,
            style.borderBottomColor,
            style.borderLeftColor,
            style.borderRightColor,
            style.fill,
            style.stroke,
          ];
          const shown =
            pseudo !== null ||
            element.closest("svg") !== null ||
            [...element.childNodes].some(
              (node) =>
                node.nodeType === 3 && (node.textContent ?? "").trim() !== "",
            ) ||
            style.backgroundColor === "rgb(220, 250, 174)" ||
            style.borderTopWidth !== "0px";
          if (shown && colours.includes("rgb(220, 250, 174)"))
            found.push(
              `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}${pseudo ?? ""}`,
            );
        }
      return found;
    });
    // Positive control: the badge is lime.
    expect(lime).toContain("p.pq");
    expect(
      lime.filter((at) => !/^span\.(logo-transfer|lite)$|^p\.pq$/.test(at)),
    ).toEqual([]);

    // The kept time follows the choice, in words.
    for (const [choice, words] of [
      ["10 min", "10 minutes"],
      ["1 hour", "1 hour"],
      ["1 day", "1 day"],
      ["3 days", "3 days"],
    ] as const) {
      const field = page.locator("fieldset", { hasText: "Link works for" });
      await field.locator("label", { hasText: choice }).click();
      await expect(field.locator(".hint")).toHaveText(
        `Files are kept for ${words} after they arrive.`,
      );
    }

    // View source: GitHub's mark and words, one link, opened with the keyboard in a new tab; and the
    // same link in the footer. (The new tab gets no way back to this page whatever rel says: the page's
    // opener policy and the browsers' own default for new tabs see to that, so rel is checked as written.)
    const source = page.getByRole("link", { name: "View source on GitHub" });
    await expect(source).toHaveText("View source");
    await expect(source.locator("svg")).toHaveAttribute("aria-hidden", "true");
    await expect(source).toHaveAttribute("rel", "noopener noreferrer");
    await expect(
      page.locator("footer").getByRole("link", { name: "View source" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/AlmondTransfer/almondtransfer-lite",
    );
    await source.focus();
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      page.keyboard.press("Enter"),
    ]);
    await opened.waitForLoadState();
    expect(opened.url()).toBe(
      "https://github.com/AlmondTransfer/almondtransfer-lite",
    );
    await opened.close();

    // On a phone: the same list, and the mark alone, still 44 pixels square to tap.
    await page.setViewportSize({ width: 390, height: 844 });
    await oneUnderAnother();
    const box = await source.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await expect(source).toHaveAccessibleName("View source on GitHub");
  } finally {
    await context.close();
  }
});

test("the links page says what was chosen, and leads back to the form", async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: BASE });
  try {
    const page = await context.newPage();
    await page.goto("/");
    for (const choice of ["10 min", "1", "10 MB"])
      await page
        .locator(".seg label", { hasText: new RegExp(`^${choice}$`) })
        .first()
        .click();
    await page
      .locator("fieldset", { hasText: "Downloads allowed" })
      .locator("label", { hasText: /^1$/ })
      .click();
    await page.locator("button.ask").click();
    await expect(page.locator(".side .eyebrow")).toHaveText("Your links");
    await expect(page.locator("h1")).toHaveText(
      "Ready. Send the first link, keep the second.",
    );
    await expect(page.locator(".side .lede")).toHaveText(
      "Works for 10 minutes · up to 1 file · 10 MB total · 1 download",
    );
    await expect(
      page.getByRole("link", { name: "Ask for more files" }),
    ).toHaveAttribute("href", "/");

    // With a password, the line says so.
    const locked = await context.newPage();
    await locked.goto("/");
    await locked.locator("#password-on").check();
    await locked.locator("button.ask").click();
    await expect(locked.locator(".side .lede")).toHaveText(
      "Works for 1 day · up to 25 files · 1 GB total · 3 downloads · password on",
    );
  } finally {
    await context.close();
  }
});

test("the links page: Share sends only the link to share, the inbox opens in a new tab, the warning comes first", async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: BASE });
  await context.addInitScript(() => {
    const shared: unknown[] = [];
    (window as { shared?: unknown[] }).shared = shared;
    Object.defineProperty(Navigator.prototype, "share", {
      configurable: true,
      value: (data: unknown) => {
        shared.push(data);
        return Promise.resolve();
      },
    });
  });
  const plain = await browser.newContext({ baseURL: BASE });
  await plain.addInitScript(() => {
    delete (Navigator.prototype as { share?: unknown }).share;
  });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(
      page.getByText("Post-quantum, end-to-end encryption"),
    ).toBeVisible();
    await expect(page.getByText("Files allowed")).toBeVisible(); // no click needed
    await expect(page.locator("form details")).toHaveCount(0);
    const { share, inbox, id } = await ask(page);

    await page.getByRole("button", { name: "Share", exact: true }).click();
    const shared = await page.evaluate(
      () => (window as { shared?: unknown[] }).shared ?? [],
    );
    expect(shared).toEqual([{ title: "Send me files", url: share }]);
    const secret = new URL(inbox).hash.slice(1);
    expect(JSON.stringify(shared)).not.toContain(secret);

    const warning = page.locator(".keep-warn");
    await expect(warning).toContainText("Save this link now.");
    expect(
      await warning.evaluate(
        (node) =>
          node.compareDocumentPosition(
            document.getElementById("inbox-link") ?? node,
          ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBeTruthy();
    await expect(warning).toHaveCSS("color", "rgb(240, 174, 156)");

    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      page.getByRole("link", { name: /Open your inbox/ }).click(),
    ]);
    await opened.waitForLoadState();
    expect(new URL(opened.url()).pathname).toBe(`/o/${id}`);
    await expect(opened.locator("h1")).toHaveText("Your inbox");
    await expect(page.locator("#inbox-link")).toHaveText(inbox); // still here

    // Without a share sheet, no Share button; the copy button is there.
    const other = await plain.newPage();
    await ask(other);
    await expect(
      other.getByRole("button", { name: "Copy link to share" }),
    ).toBeVisible();
    await expect(
      other.getByRole("button", { name: "Share", exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.close();
    await plain.close();
  }
});

test("report abuse: an inbox link is refused and never sent; a request link sends what the request says, and no key", async ({
  browser,
}) => {
  const requester = await browser.newContext({ baseURL: BASE });
  const reporter = await browser.newContext({ baseURL: BASE });
  try {
    const page = await requester.newPage();
    await page.goto("/");
    await page.fill("#name", "Your bank");
    await page.fill("#message", "Upload a photo of your card.");
    await page.locator("button.ask").click();
    const share = (await page.locator("#share-link").textContent()) ?? "";
    const inbox = (await page.locator("#inbox-link").textContent()) ?? "";
    const id = new URL(share).pathname.slice(3);
    const secrets = [
      new URL(share).hash.slice(1),
      new URL(inbox).hash.slice(1),
    ];
    expect(secrets.every((secret) => secret.length === 43)).toBe(true);

    const sent: { url: string; body: string }[] = [];
    reporter.on("request", (request) => {
      sent.push({ url: request.url(), body: request.postData() ?? "" });
    });
    const tab = await reporter.newPage();
    await tab.goto(share);
    await tab.getByRole("link", { name: "Report this request" }).click();
    await expect(tab.locator("h1")).toHaveText("Report abuse");
    await expect(tab.locator("#report-link")).toHaveValue(share);

    await tab.fill("#report-link", inbox);
    await tab.getByText("Phishing or a scam").click();
    await tab.getByRole("button", { name: "Send report" }).click();
    await expect(tab.getByRole("status")).toHaveText(/^That is an inbox link/);
    const leaked = (text: string) => secrets.some((s) => text.includes(s));
    expect(
      sent.filter((r) => r.url.includes("/api/") && leaked(r.url + r.body)),
    ).toEqual([]);
    expect(sent.filter((r) => /\/api\/.*\/report$/.test(r.url))).toEqual([]);

    // What happened needs 15 characters, counted after trimming (D50).
    await tab.fill("#report-link", share);
    await tab.fill("#report-details", "  Too short.   ");
    await tab.getByRole("button", { name: "Send report" }).click();
    await expect(tab.getByRole("status")).toHaveText(
      "Tell us what happened, in at least 15 characters.",
    );
    await expect(tab.locator("#report-details")).toBeFocused();
    expect(sent.filter((r) => /\/api\/.*\/report$/.test(r.url))).toEqual([]);

    await tab.fill("#report-details", "It asks for my card.");
    await tab.fill("#report-email", "reader@example.com");
    const [posted] = await Promise.all([
      tab.waitForRequest(`**/api/requests/${id}/report`),
      tab.getByRole("button", { name: "Send report" }).click(),
    ]);
    await expect(
      tab.getByText("Thank you. Your report was sent."),
    ).toBeVisible();
    expect(JSON.parse(posted.postData() ?? "")).toEqual({
      reason: "phishing",
      details: "It asks for my card.",
      email: "reader@example.com",
      name: "Your bank",
      message: "Upload a photo of your card.",
    });
    // Positive control above: the recording saw the report. No key went anywhere in the API.
    expect(
      sent.filter((r) => r.url.includes("/api/") && leaked(r.url + r.body)),
    ).toEqual([]);

    await tab
      .getByRole("link", { name: "Frequently asked questions", exact: true })
      .click();
    await expect(
      tab.getByText("Why ask for files, instead of having them sent?"),
    ).toBeVisible();
    const code = "https://github.com/AlmondTransfer/almondtransfer-lite";
    for (const [name, href] of [
      ["See the code", code],
      ["Instructions", `${code}/blob/main/docs/SELF-HOSTING.md`],
      ["tell us privately", `${code}/security/policy`],
    ] as const)
      await expect(
        tab.getByRole("link", { name, exact: true }),
      ).toHaveAttribute("href", href);
    await tab.goto(`${BASE}/`);
    await expect(tab.getByText("Free and open source")).toBeVisible();
  } finally {
    await reporter.close();
    await requester.close();
  }
});

test("the QR code is the link to share, module for module, and never the inbox link", async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: BASE });
  try {
    const page = await context.newPage();
    const { share, inbox } = await ask(page);
    const figure = page.locator("#share-qr");
    await expect(figure).toBeHidden();
    const toggle = page.getByRole("button", { name: "QR code" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(figure).toBeVisible();
    await expect(
      page.getByRole("img", { name: "QR code of the link to share" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Hide QR code" }),
    ).toHaveAttribute("aria-expanded", "true");

    // Read the drawing back: one "M x y h run" per run of dark modules, inside a 4-module margin.
    const d = (await figure.locator("path").getAttribute("d")) ?? "";
    const viewBox = (await figure.locator("svg").getAttribute("viewBox")) ?? "";
    const size = Number(viewBox.split(" ")[2]) - 8;
    const drawn = new Uint8Array(size * size);
    for (const [, x, y, run] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g))
      for (let i = 0; i < Number(run); i++)
        drawn[(Number(y) - 4) * size + Number(x) - 4 + i] = 1;
    const expected = encodeQr(new TextEncoder().encode(share));
    expect(size).toBe(expected.size);
    expect(drawn.reduce((a, b) => a + b, 0)).toBeGreaterThan(100);
    expect(Buffer.from(drawn).equals(Buffer.from(expected.modules))).toBe(true);
    const ofInbox = encodeQr(new TextEncoder().encode(inbox));
    expect(Buffer.from(drawn).equals(Buffer.from(ofInbox.modules))).toBe(false);

    await page.getByRole("button", { name: "Hide QR code" }).click();
    await expect(figure).toBeHidden();
  } finally {
    await context.close();
  }
});

test("while sending, a file's row says how much has arrived, as the overall bar does, with no separate encrypting step", async ({
  browser,
}) => {
  // Three parts of the 16 MiB part size, so there are steps between nothing and everything.
  const root = mkdtempSync(join(tmpdir(), "almond-parts-"));
  const path = join(root, "three-parts.bin");
  writeFileSync(path, Buffer.alloc(40 * 1024 * 1024, 7));
  expect(readFileSync(path).length).toBe(40 * 1024 * 1024);
  const requester = await browser.newContext({ baseURL: BASE });
  const sender = await browser.newContext({ baseURL: BASE });
  try {
    const { share } = await ask(await requester.newPage());
    const sending = await sender.newPage();
    await sending.goto(share);
    await sending.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      new MutationObserver(() => {
        const state = document.querySelector(".item .state")?.textContent;
        const overall = document.querySelector(".overall-pct")?.textContent;
        if (state == null || overall == null) return;
        const now = `${state}|${overall}`;
        if (seen.at(-1) !== now) seen.push(now);
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await send(sending, { files: [path] }, 1);
    const seen = await sending.evaluate(
      () => (window as unknown as { seen: string[] }).seen,
    );
    // Positive control: the sending was watched between nothing and everything.
    expect(seen.some((s) => /^Sending [1-9]\d?%\|/.test(s))).toBe(true);
    // The rows give way to "Sent." (checked by send) as the last part arrives.
    expect(seen.at(-1)).toBe("Sending 100%|100%");
    let last = 0;
    for (const entry of seen) {
      const [state = "", overall = ""] = entry.split("|");
      expect(state).toMatch(/^(Waiting|Sending \d+%|Sent)$/);
      if (state.startsWith("Sending ")) {
        expect(state.slice("Sending ".length)).toBe(overall);
        const now = Number(overall.slice(0, -1));
        expect(now).toBeGreaterThanOrEqual(last);
        last = now;
      }
    }
  } finally {
    await sender.close();
    await requester.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/** Every request a context makes: address, headers and body. */
function recordAll(context: BrowserContext) {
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

test("a password: the inbox link alone opens nothing, a wrong password is refused, and the password never reaches the server (C10)", async ({
  browser,
  playwright,
  browserName,
}) => {
  test.setTimeout(90_000);
  const disk = makeFiles("pw");
  const asker = await browser.newContext({ baseURL: BASE });
  const sender = await browser.newContext({ baseURL: BASE });
  const other = await requesterBrowser(playwright[browserName]);
  const seen = [asker, sender, other.context].map(recordAll);
  try {
    const page = await asker.newPage();
    await page.goto("/");
    await expect(page.locator("#password")).toBeHidden(); // off by default
    await page.locator("#password-on").check();
    const password = await page.locator("#password").inputValue();
    expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9!#$%&*+\-=?@^_]{20}$/);
    await expect(page.locator(".pw-strength")).toContainText("Very strong.");
    await page.locator("button.ask").click();
    const share = await page.locator("#share-link").textContent();
    const inbox = await page.locator("#inbox-link").textContent();
    if (!share || !inbox) throw new Error("no links");
    expect(inbox).toMatch(/\/o\/[\w-]{22}#p\.[\w-]{43}$/);
    const id = new URL(share).pathname.slice(3);

    // The links page shows the password hidden, and shows it when asked.
    const shown = page.locator("#inbox-password");
    await expect(shown).toHaveAttribute("type", "password");
    await expect(page.locator(".keep-warn")).toContainText(
      "Save this link and your password now.",
    );
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(shown).toHaveAttribute("type", "text");
    await expect(shown).toHaveValue(password);

    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("two-pw.txt")] }, 1);

    // Another browser, with the inbox link: it asks for the password, and lists nothing until it is right.
    const opened = await other.context.newPage();
    await opened.goto(inbox);
    await expect(opened.locator("h1")).toHaveText("Enter your inbox password");
    await opened.locator("#inbox-password").fill(`${password}x`);
    await opened.getByRole("button", { name: "Open inbox" }).click();
    await expect(opened.getByRole("status")).toHaveText(
      "That password isn't right. Check it and try again.",
      { timeout: 15_000 },
    );
    await expect(opened.locator(".dlv")).toHaveCount(0);
    await opened.locator("#inbox-password").fill(password);
    await opened.getByRole("button", { name: "Open inbox" }).click();
    await expect(opened.locator(".dlv")).toHaveCount(1, { timeout: 15_000 });
    const saved = await download(opened, 0, "Download");
    expect(
      saved.bytes.equals(disk.files["two-pw.txt"] ?? Buffer.alloc(0)),
    ).toBe(true);
    // It asks again next time: this browser kept the inbox, not the password's key.
    await opened.goto(`/o/${id}`);
    await expect(opened.locator("h1")).toHaveText("Enter your inbox password");
    // The browser that asked opens it without the password.
    await page.goto(`/o/${id}`);
    await expect(page.locator(".dlv")).toHaveCount(1);

    const secret = fromBase64url(new URL(inbox).hash.slice(3), 32);
    const root = await passwordRoot(secret, password);
    const sent = seen.flat().join("\n");
    expect(sent).toContain(toBase64url(requesterKeys(root).ownerToken)); // positive control
    for (const value of [
      password,
      encodeURIComponent(password),
      toBase64url(secret),
      toBase64url(root),
    ])
      expect(sent.includes(value), value).toBe(false);
  } finally {
    await asker.close();
    await sender.close();
    await other.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a wrong inbox link never replaces the inbox this browser saved: the request's own files still open", async ({
  browser,
  playwright,
  browserName,
}) => {
  test.setTimeout(90_000);
  const disk = makeFiles("wl");
  const requester = await requesterBrowser(playwright[browserName]);
  const sender = await browser.newContext({ baseURL: BASE });
  const saved = (page: Page) =>
    page.evaluate(() => localStorage.getItem("inboxes"));
  try {
    const page = await requester.context.newPage();
    const { share, inbox, id } = await ask(page);
    const sending = await sender.newPage();
    await sending.goto(share);
    await send(sending, { files: [disk.path("two-wl.txt")] }, 1);
    const before = await saved(page);
    expect(before).toContain(new URL(inbox).hash.slice(1)); // it holds the inbox's secret

    // Anyone with the request link knows the inbox's address, and can add a secret of their own to it.
    const wrong = toBase64url(new Uint8Array(32).fill(7));
    for (const fragment of [wrong, `p.${wrong}`]) {
      const opened = await requester.context.newPage();
      await opened.goto(`/o/${id}#${fragment}`);
      if (fragment === wrong)
        await expect(opened.locator("h1")).toHaveText(
          "This inbox link doesn't work",
        );
      else {
        await expect(opened.locator("h1")).toHaveText(
          "Enter your inbox password",
        );
        await opened.locator("#inbox-password").fill("any password at all");
        await opened.getByRole("button", { name: "Open inbox" }).click();
        await expect(opened.getByRole("status")).toHaveText(
          "That password isn't right. Check it and try again.",
          { timeout: 15_000 },
        );
      }
      await expect(opened.locator(".dlv")).toHaveCount(0);
      expect(await saved(opened), fragment).toBe(before);
      await opened.close();
    }

    // The browser that asked still opens the inbox without its link, and its files.
    await page.goto(`/o/${id}`);
    await expect(page.locator(".dlv")).toHaveCount(1);
    const file = await download(page, 0, "Download");
    expect(file.bytes.equals(disk.files["two-wl.txt"] ?? Buffer.alloc(0))).toBe(
      true,
    );

    // The right link, on a browser that has not seen the inbox, opens and saves it.
    const other = await browser.newContext({ baseURL: BASE });
    const elsewhere = await other.newPage();
    await elsewhere.goto(inbox);
    await expect(elsewhere.locator(".dlv")).toHaveCount(1);
    expect(await saved(elsewhere)).toContain(new URL(inbox).hash.slice(1));
    await other.close();
  } finally {
    await sender.close();
    await requester.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a password shorter than 12 characters is refused on the page, and nothing is sent; suggestions follow the choices", async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: BASE });
  const made: string[] = [];
  context.on("request", (request: Request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/requests"))
      made.push(request.url());
  });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await page.locator("#password-on").check();

    // Digits only, 30 long; the last kind left cannot be turned off.
    await page.locator("#password-length").fill("30");
    for (const kind of ["upper", "lower", "symbols", "digits"])
      await page.locator(`label[for=password-${kind}]`).click();
    await expect(page.locator("#password-digits")).toBeChecked();
    expect(await page.locator("#password").inputValue()).toMatch(/^[2-9]{30}$/);

    await page.locator("#password").fill("sunflower");
    await page.locator("button.ask").click();
    await page.waitForTimeout(500);
    expect(made).toEqual([]);
    await expect(page.locator(".pw-strength")).toContainText(
      "Too short: 9 of at least 12 characters.",
    );
    await expect(page.locator("#password")).toBeFocused();

    await page.locator("#password").fill("sunflower in june");
    await page.locator("button.ask").click();
    await expect(page.locator("#inbox-link")).toContainText("#p.");
    expect(made).toHaveLength(1); // positive control: the recording sees a request being made
  } finally {
    await context.close();
  }
});

test("a long page's title is at the top of the green pane, in view when it opens", async ({
  page,
}) => {
  for (const path of ["/faq", "/how"]) {
    await page.goto(`${BASE}${path}`);
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    // Positive control: the page is long enough that a centred title would be out of view.
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );
    const screen = page.viewportSize()?.height ?? 0;
    expect(screen).toBeGreaterThan(0);
    expect(height, path).toBeGreaterThan(2 * screen);
    const title = await page.locator("h1").boundingBox();
    const logo = await page.locator(".brand").boundingBox();
    expect(title, path).not.toBeNull();
    expect(logo, path).not.toBeNull();
    // Below the logo, and well within the first screen.
    expect(title?.y ?? 0, path).toBeGreaterThan(
      (logo?.y ?? 0) + (logo?.height ?? 0),
    );
    expect((title?.y ?? 0) + (title?.height ?? 0), path).toBeLessThan(
      screen / 2,
    );
  }
});
