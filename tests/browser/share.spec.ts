// Sharing files (DECISIONS D71; THREAT-MODEL.md, C13), in each engine: one link opens them in another
// browser and changes nothing, and the browser that shared them deletes them.
//
// Seen failing on 2026-12-22, in Chromium, each break applied and then undone:
// - "one link opens": with a delete button on the receiver's page; with a deleted share kept in the
//   browser's list.
// - "send no secret": with the receiver's page sending the link's fragment; with the share's name sent as
//   written; with the manage token made from the link's secret.
// - "a share with a password": with the password sent; with a link that does not say there is one; with a
//   nearly right password taken.
// - "the first page": with / opening Ask; with a headline of its own on /ask. Without /ask at all, the
//   build stops: the page cannot be drawn. With a tab's click loading its page; with both tabs marked open.
//   On 2026-12-25, without the 5-day choice; and with its row as wide on a phone as elsewhere.
// - "a tab keeps": with a form made again each time; with a held key not noticed; with Back changing
//   nothing; with no entry in the history; with a form still at work after a failure, on each tab; with the
//   other tab's files still held once the new links are shown.
// - "Back from the new links": with Back changing nothing there; with a form at work not noticed.
// - "refuses more than": without the limit on files, and without the one on size.
// - "stopped": with a stopped upload showing its link; with starting over deleting nothing.
// - "asks before it is left": with the page never asking; with the password left out of what to copy.
// - "keeps nothing": with the refusal to keep it not noticed.
// - "only its own page": with /s/ taking an inbox, /o/ a share, and /r/ a share.
// - "one download": with a used-up file still offered; with names shown as they came; with a number left
//   said for no limit.
// - "reporting": with the report page sending the link as typed.
// - "a large share", on 2026-12-25: with the note never drawn; with it drawn for any share; and with it shown
//   on a computer too.
import { readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import {
  expect,
  test,
  type BrowserContext,
  type Dialog,
  type Page,
  type Route,
} from "@playwright/test";
import {
  fromBase64url,
  passwordRoot,
  recipientOf,
  requesterKeys,
  sealCard,
  senderKeys,
  toBase64url,
} from "../../packages/crypto/src/index.ts";
import {
  BASE,
  asksToLeave,
  holdBucket,
  makeFiles,
  readZip,
  recordAll,
  requesterBrowser,
  sha256,
} from "./app.ts";

async function choose(
  page: Page,
  chosen: { folder?: string; files?: string[] },
) {
  if (chosen.folder)
    await page.locator("input[webkitdirectory]").setInputFiles(chosen.folder);
  if (chosen.files)
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles(chosen.files);
}

/** Presses the button, and gives the link the page then shows. */
async function shared(page: Page) {
  await page.locator("button.send").click();
  const text = page.locator("#share-link");
  await expect(text).toBeVisible({ timeout: 30_000 });
  const link = (await text.textContent()) ?? "";
  expect(link).toMatch(
    /^http:\/\/127\.0\.0\.1:4173\/s\/[\w-]{22}#(p\.)?[\w-]{43}$/,
  );
  return { link, id: new URL(link).pathname.slice(3) };
}

/** Downloads with the button named `label`: what was saved, and its name. */
async function download(page: Page, label: string) {
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: label, exact: true }).click(),
  ]);
  const path = await saved.path();
  return { name: saved.suggestedFilename(), path, bytes: readFileSync(path) };
}

/** The manage token this browser keeps for a share. */
const manageTokenIn = (page: Page, id: string) =>
  page.evaluate((share) => {
    const all = JSON.parse(localStorage.getItem("shares") ?? "[]") as {
      id: string;
      manageToken: string;
    }[];
    return all.find((saved) => saved.id === share)?.manageToken;
  }, id);

test("one link opens the files in another browser and deletes nothing; the browser that shared deletes them", async ({
  browser,
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const hash = (path: string) => sha256(disk.files[path] ?? Buffer.alloc(0));
  const sharer = await browser.newContext({ baseURL: BASE });
  const receiver = await requesterBrowser(playwright[browserName]);
  try {
    const page = await sharer.newPage();
    await page.goto("/");
    await choose(page, {
      folder: disk.path("Folder-m"),
      files: [disk.path("one-m.pdf"), disk.path("two-m.txt")],
    });
    await expect(page.locator("button.send")).toHaveText(
      "Encrypt and share 5 files",
    );
    await page.fill("#name", "Lease papers");
    await page.fill("#message", "The signed copies are inside.");
    const { link, id } = await shared(page);
    await expect(page.locator(".open-warn")).toContainText(
      "Anyone with this link can open the files.",
    );

    // Another browser, with the link only.
    const opened = await receiver.context.newPage();
    await opened.goto(link);
    await expect(opened.locator("h1")).toHaveText("Lease papers");
    expect(opened.url()).toBe(`${BASE}/s/${id}`); // the key is gone from the address bar
    await expect(opened.locator(".request-msg")).toHaveText(
      "The signed copies are inside.",
    );
    await expect(opened.locator(".request-warn")).toContainText(
      "We don't know who they are",
    );
    await expect(opened.locator(".item-name")).toHaveText([
      "Folder-m",
      "one-m.pdf",
      "two-m.txt",
    ]);
    await expect(opened.getByRole("button", { name: /delete/i })).toHaveCount(
      0,
    );

    const all = await download(opened, "Download all");
    expect(all.name).toBe("Lease papers.zip");
    expect(readZip(all.path)).toEqual(
      Object.fromEntries(
        [
          "Folder-m/Sub/a-m.txt",
          "Folder-m/Sub/b.txt",
          "Folder-m/c.txt",
          "one-m.pdf",
          "two-m.txt",
        ].map((path) => [path, hash(path)]),
      ),
    );
    const single = await download(opened, "Download one-m.pdf");
    expect([single.name, sha256(single.bytes)]).toEqual([
      "one-m.pdf",
      hash("one-m.pdf"),
    ]);
    const folder = await download(opened, "Download Folder-m");
    expect(folder.name).toBe("Folder-m.zip");
    expect(Object.keys(readZip(folder.path)).sort()).toEqual([
      "Folder-m/Sub/a-m.txt",
      "Folder-m/Sub/b.txt",
      "Folder-m/c.txt",
    ]);
    const rows = opened.locator(".item");
    await expect(rows.nth(1)).toContainText("8 downloads left");
    await expect(rows.nth(2)).toContainText("9 downloads left");

    // A reload in the same tab still works. This browser cannot manage the share: it has no token.
    await opened.reload();
    await expect(opened.locator(".item-name")).toHaveCount(3);
    expect(await manageTokenIn(opened, id)).toBeUndefined();
    await opened.goto(`/m/${id}`);
    await expect(opened.locator("h1")).toHaveText(
      "These files aren't saved in this browser",
    );

    // The browser that shared: listed on the first page, with the counts; it deletes one, then all.
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Your shared files on this browser" })
      .getByRole("link", { name: "Lease papers" })
      .click();
    await expect(page.locator("h1")).toHaveText("Lease papers");
    const mine = page.locator(".item");
    await expect(mine.nth(1)).toContainText("downloaded 2 times");
    await expect(mine.nth(2)).toContainText("downloaded once");
    await mine.nth(1).getByRole("button", { name: "Delete" }).click();
    await mine.nth(1).getByRole("button", { name: "Delete this file" }).click();
    await expect(mine).toHaveCount(2);
    await opened.goto(link);
    await expect(opened.locator(".item-name")).toHaveText([
      "Folder-m",
      "two-m.txt",
    ]);
    await page.getByRole("button", { name: "Delete everything now" }).click();
    await page
      .getByRole("button", { name: "Delete everything", exact: true })
      .click();
    await expect(page.locator("h1")).toHaveText("Everything is deleted");
    await opened.goto(link);
    await expect(opened.locator("h1")).toHaveText("These files are gone");
    await page.goto("/");
    await expect(page.locator(".tabs")).toBeVisible(); // positive control: the page is drawn
    await expect(page.getByRole("link", { name: "Lease papers" })).toHaveCount(
      0,
    );
  } finally {
    await sharer.close();
    await receiver.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("sharing and opening send no secret, name or content to the server, and the link holds no token that deletes (C13)", async ({
  browser,
  playwright,
  browserName,
}) => {
  const marker = "Zq8marker";
  const disk = makeFiles(marker);
  const sharer = await browser.newContext({ baseURL: BASE });
  const receiver = await requesterBrowser(playwright[browserName]);
  const sent = {
    sharer: recordAll(sharer),
    receiver: recordAll(receiver.context),
  };
  try {
    const page = await sharer.newPage();
    await page.goto("/");
    await choose(page, { folder: disk.path(`Folder-${marker}`) });
    await page.fill("#name", `Name-${marker}`);
    const { link, id } = await shared(page);
    const opened = await receiver.context.newPage();
    await opened.goto(link);
    await download(opened, "Download all");
    await expect(opened.locator(".dl-ready")).toBeVisible();
    // The browser that shared, using its token.
    await page.goto(`/m/${id}`);
    await page.locator(".item").getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete folder" }).click();
    await expect(page.locator(".empty")).toBeVisible();

    const secret = new URL(link).hash.slice(1);
    const keys = requesterKeys(fromBase64url(secret, 32));
    const everything = [...sent.sharer, ...sent.receiver].join("\n");
    for (const [what, value] of Object.entries({
      secret,
      identity: keys.identity,
      linkKey: toBase64url(keys.linkKey),
      marker,
    }))
      expect(everything.includes(value), what).toBe(false);
    // Positive controls: each browser's own token was recorded.
    const manageToken = (await manageTokenIn(page, id)) ?? "";
    expect(manageToken).toMatch(/^[\w-]{43}$/);
    expect(sent.sharer.join("\n")).toContain(manageToken);
    expect(sent.receiver.join("\n")).toContain(toBase64url(keys.ownerToken));
    // The token that deletes is not the link's, and never reached the other browser.
    expect([secret, toBase64url(keys.ownerToken)]).not.toContain(manageToken);
    expect(sent.receiver.join("\n")).not.toContain(manageToken);
  } finally {
    await sharer.close();
    await receiver.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a share with a password: the link alone opens nothing, a wrong password is refused, and the password is never sent", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const disk = makeFiles("sp");
  const sharer = await browser.newContext({ baseURL: BASE });
  const receiver = await browser.newContext({ baseURL: BASE });
  const sent = [recordAll(sharer), recordAll(receiver)];
  try {
    const page = await sharer.newPage();
    await page.goto("/");
    await choose(page, { files: [disk.path("two-sp.txt")] });
    await page.locator("#password-on").check();
    const password = await page.locator("#password").inputValue();
    expect(password).toHaveLength(20);
    const { link, id } = await shared(page);
    expect(link).toContain("#p.");
    await expect(page.locator(".open-warn")).toContainText(
      "Anyone with this link and the password",
    );
    await expect(page.locator("#share-password")).toHaveAttribute(
      "type",
      "password",
    );
    await expect(page.locator("#share-password")).toHaveValue(password);

    const opened = await receiver.newPage();
    await opened.goto(link);
    await expect(opened.locator("h1")).toHaveText("Enter the password");
    await opened.locator("#share-password").fill(`${password}x`);
    await opened.getByRole("button", { name: "Open files" }).click();
    await expect(opened.getByRole("status")).toHaveText(
      "That password isn't right. Check it and try again.",
      { timeout: 15_000 },
    );
    await expect(opened.locator(".item")).toHaveCount(0);
    await opened.locator("#share-password").fill(password);
    await opened.getByRole("button", { name: "Open files" }).click();
    await expect(opened.locator(".item-name")).toHaveText("two-sp.txt", {
      timeout: 15_000,
    });
    // The browser that shared needs no password to see and delete them.
    await page.goto(`/m/${id}`);
    await expect(page.locator(".item-name")).toHaveText("two-sp.txt");

    const secret = fromBase64url(new URL(link).hash.slice(3), 32);
    const root = await passwordRoot(secret, password);
    const everything = sent.flat().join("\n");
    expect(everything).toContain(toBase64url(requesterKeys(root).ownerToken)); // positive control
    for (const value of [
      password,
      encodeURIComponent(password),
      toBase64url(secret),
      toBase64url(root),
    ])
      expect(everything.includes(value), value).toBe(false);
  } finally {
    await sharer.close();
    await receiver.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("Share files is the first page and Ask for files has an address of its own; the green pane is the same on both", async ({
  page,
}) => {
  const pane = async () => ({
    h1: await page.locator("h1").innerText(),
    h2: await page.locator(".side h2").innerText(),
    promises: await page.locator(".zero").innerText(),
  });
  const tabs = page.getByRole("navigation", { name: "Share or ask" });
  const open = tabs.locator("[aria-current=page]");

  await page.goto("/");
  await expect(open).toHaveText("Share files");
  await expect(tabs.getByRole("link")).toHaveText([
    "Share files",
    "Ask for files",
  ]);
  await expect(page.locator(".drop")).toBeVisible();
  await expect(
    page.locator("fieldset", { hasText: "Link works for" }).locator("label"),
  ).toHaveText(["10 min", "1 hour", "1 day", "3 days", "5 days"]);
  // What is chosen at first (D71).
  for (const [legend, choice] of [
    ["Link works for", "1 day"],
    ["Downloads per file", "10"],
  ] as const)
    await expect(
      page
        .locator("fieldset", { hasText: legend })
        .locator("input:checked + label"),
    ).toHaveText(choice);
  await expect(page).toHaveTitle(/^Share files securely/);
  const sharePane = await pane();
  expect(sharePane.h1).toBe("Share and receive files privately.");
  const at = await tabs.boundingBox();
  const drawn = await page.locator(".side").elementHandle();

  await tabs.getByRole("link", { name: "Ask for files" }).click();
  await expect(page).toHaveURL(`${BASE}/ask`);
  await expect(open).toHaveText("Ask for files");
  await expect(page.locator("button.ask")).toBeVisible();
  await expect(page.locator(".drop")).toHaveCount(0);
  await expect(page).toHaveTitle(/^Ask for files securely/);
  expect(await pane()).toEqual(sharePane);
  expect(await tabs.boundingBox()).toEqual(at); // the tabs stay where they are
  // The green pane was not drawn again: it is the same one, in the same page.
  expect(await drawn.evaluate((side) => side.isConnected)).toBe(true);

  // A link to that tab opens it directly, and the wordmark leads back to sharing.
  const linked = await page.context().newPage();
  await linked.goto(`${BASE}/ask`);
  await expect(linked.locator("button.ask")).toBeVisible();
  await linked
    .getByRole("link", { name: "Almond Transfer Lite, home" })
    .click();
  await expect(linked.locator(".drop")).toBeVisible();

  // The rows of choices fit the smallest phones: the longest one here has five (D80).
  await linked.setViewportSize({ width: 320, height: 640 });
  const row = linked
    .locator("fieldset", { hasText: "Link works for" })
    .locator(".seg");
  await expect(row.locator("label")).toHaveCount(5);
  const { needed, given } = await row.evaluate((seg) => ({
    needed: seg.scrollWidth,
    given: seg.clientWidth,
  }));
  expect(needed).toBeLessThanOrEqual(given);
});

test("a tab keeps what is in it while the other is open; Back and Forward open them, and a key held a new page", async ({
  browser,
}) => {
  const disk = makeFiles();
  const context = await browser.newContext({ baseURL: BASE });
  try {
    const page = await context.newPage();
    const tab = (name: string) =>
      page
        .getByRole("navigation", { name: "Share or ask" })
        .getByRole("link", { name });
    let asked = 0;
    const answer = (dialog: Dialog) => {
      asked++;
      void dialog.accept();
    };
    page.on("dialog", answer);
    await page.goto("/");
    await choose(page, { files: [disk.path("two-m.txt")] });
    await page.locator("#name").fill("Lease papers");
    await expect(page.locator(".item-name")).toHaveText("two-m.txt");

    await tab("Ask for files").click();
    await expect(page.locator("button.ask")).toBeVisible();
    await expect(page.locator("#name")).toHaveValue("");
    await page.locator("#name").fill("Q4 receipts");

    await page.goBack();
    await expect(page).toHaveURL(`${BASE}/`);
    await expect(page).toHaveTitle(/^Share files securely/);
    await expect(page.locator(".item-name")).toHaveText("two-m.txt");
    await expect(page.locator("#name")).toHaveValue("Lease papers");
    await page.goForward();
    await expect(page).toHaveURL(`${BASE}/ask`);
    await expect(page.locator("#name")).toHaveValue("Q4 receipts");

    // Also after links could not be made.
    let refused = 0;
    const refuse = (route: Route) => {
      refused++;
      return route.abort();
    };
    await page.route(/\/api\/(requests|shares)$/, refuse);
    for (const [name, submit, value] of [
      ["Share files", "button.send", "Lease papers"],
      ["Ask for files", "button.ask", "Q4 receipts"],
    ] as const) {
      await tab(name).click();
      await page.locator(submit).click();
      await expect.poll(() => refused).toBe(name === "Share files" ? 1 : 2);
      await expect(page.locator(submit)).toBeEnabled();
      await tab(
        name === "Share files" ? "Ask for files" : "Share files",
      ).click();
      await tab(name).click();
      await expect(page.locator("#name")).toHaveValue(value);
    }
    await page.unroute(/\/api\/(requests|shares)$/, refuse);

    const [other] = await Promise.all([
      context.waitForEvent("page"),
      tab("Share files").click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await expect(other.locator(".drop")).toBeVisible();
    await expect(page.locator("#name")).toHaveValue("Q4 receipts");
    expect(asked).toBe(0);
    page.off("dialog", answer);

    // The files are still there to lose, so leaving asks; not once this page shows new links instead.
    expect(await asksToLeave(page)).toBe(true);
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.resolve();
    });
    await page.locator("button.ask").click();
    await page.getByRole("button", { name: "Copy inbox link" }).click();
    await expect.poll(() => asksToLeave(page)).toBe(false);
  } finally {
    await context.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("Back from the new links opens the tab before them, and a tab chosen while they are made is loaded afresh", async ({
  page,
}) => {
  const tab = (name: string) =>
    page
      .getByRole("navigation", { name: "Share or ask" })
      .getByRole("link", { name });
  await page.goto("/");
  await tab("Ask for files").click();
  await page.locator("button.ask").click();
  await expect(page.locator("#inbox-link")).toBeAttached();
  // Accepted: the inbox link is not copied, so it asks first.
  let asked = 0;
  page.on("dialog", (dialog) => {
    asked++;
    void dialog.accept();
  });
  await page.goBack();
  await expect(page.locator(".drop")).toBeVisible();
  await expect(page.locator("#inbox-link")).toHaveCount(0);
  await expect(page).toHaveURL(`${BASE}/`);
  expect(asked).toBe(1);

  // The answer is held back, so the form is still at work when the other tab is chosen.
  await tab("Ask for files").click();
  let made = 0;
  await page.route("**/api/requests", () => {
    made++;
  });
  await page.locator("button.ask").click();
  await expect.poll(() => made).toBe(1);
  const before = await page.locator(".side").elementHandle();
  await tab("Share files").click();
  await expect(page.locator(".drop")).toBeVisible();
  await expect(before.evaluate(() => true)).rejects.toThrow(); // it went with its page
});

test("the page refuses more than 20 files or 3 GB, and sends nothing", async ({
  browser,
}) => {
  const disk = makeFiles();
  const context = await browser.newContext({ baseURL: BASE });
  const sent = recordAll(context);
  try {
    const page = await context.newPage();
    await page.goto("/");
    const button = page.locator("button.send");
    const many = Array.from({ length: 21 }, (_, n) => {
      const path = disk.path(`n-${String(n)}.txt`);
      writeFileSync(path, String(n));
      return path;
    });
    await choose(page, { files: many });
    await expect(page.getByRole("status")).toHaveText(
      "That is 21 files; one link takes up to 20.",
    );
    await expect(button).toBeDisabled();
    await page.getByRole("button", { name: "Remove n-0.txt" }).click();
    await expect(button).toBeEnabled(); // positive control: 20 may go

    await page.goto("/how"); // the page asks first: answered by leaving
    await page.goto("/");
    const large = disk.path("large.bin");
    writeFileSync(large, "");
    truncateSync(large, 3 * 1024 ** 3 + 1);
    await choose(page, { files: [large] });
    await expect(page.getByRole("status")).toHaveText(
      "That is 3 GB; one link takes up to 3 GB.",
    );
    await expect(button).toBeDisabled();
    expect(sent.filter((said) => said.includes("/api/"))).toEqual([]);
  } finally {
    await context.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("an upload that is stopped shares nothing; the rest can go on, and starting over deletes what went up", async ({
  browser,
}) => {
  const disk = makeFiles();
  const context = await browser.newContext({ baseURL: BASE });
  const calls: string[] = [];
  context.on("request", (request) => {
    const { pathname } = new URL(request.url());
    const call = /^\/api\/(shares$|requests\/[\w-]{22}\/\w+$)/.exec(pathname);
    if (call) calls.push(pathname.split("/").at(-1) ?? "");
  });
  try {
    const page = await context.newPage();
    /** Chooses two files and stops as the first goes up. */
    const stopped = async () => {
      await choose(page, {
        files: [disk.path("one-m.pdf"), disk.path("two-m.txt")],
      });
      const upload = await holdBucket(page);
      await page.locator("button.send").click();
      await expect.poll(() => upload.asked).toBe(true);
      await page.getByRole("button", { name: "Stop" }).click();
      await expect(page.locator(".sent-title")).toHaveText("Stopped.");
      upload.go();
      await expect(page.locator("h1")).toHaveText("Nothing is shared yet.");
      await expect(page.locator(".sent-text")).toHaveText(
        "0 of 2 files were uploaded.",
      );
      await expect(page.locator("#share-link")).toHaveCount(0);
    };
    await page.goto("/");
    await stopped();
    expect(calls).not.toContain("finish");

    await page
      .getByRole("button", { name: "Encrypt and share the rest" })
      .click();
    const text = page.locator("#share-link");
    await expect(text).toBeVisible({ timeout: 30_000 });
    expect(calls.filter((call) => call === "shares")).toHaveLength(1); // the same share
    expect(calls.at(-1)).toBe("finish");
    const link = (await text.textContent()) ?? "";
    const opened = await context.newPage();
    await opened.goto(link);
    await expect(opened.locator(".item-name")).toHaveText([
      "one-m.pdf",
      "two-m.txt",
    ]);

    const again = await context.newPage();
    calls.length = 0;
    await again.goto("/");
    await choose(again, { files: [disk.path("one-m.pdf")] });
    const upload = await holdBucket(again);
    await again.locator("button.send").click();
    await expect.poll(() => upload.asked).toBe(true);
    await again.getByRole("button", { name: "Stop" }).click();
    upload.go();
    await again.getByRole("button", { name: "Start over" }).click();
    await expect(again.locator(".drop")).toBeVisible();
    await expect.poll(() => calls.at(-1)).toBe("delete");
  } finally {
    await context.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

/** A page for sharing one small file, with the clipboard allowed where a test has to say so. */
async function readyToShare(
  context: BrowserContext,
  browserName: string,
  file: string,
) {
  if (browserName === "chromium")
    await context.grantPermissions(["clipboard-write"]);
  const page = await context.newPage();
  await page.goto("/");
  await choose(page, { files: [file] });
  return page;
}

test("the page with the link asks before it is left until the link is copied, and the password if there is one", async ({
  browser,
  browserName,
}) => {
  const disk = makeFiles();
  const context = await browser.newContext({ baseURL: BASE });
  try {
    const file = disk.path("two-m.txt");
    const page = await readyToShare(context, browserName, file);
    expect(await asksToLeave(page)).toBe(true); // a file is chosen
    await shared(page);
    expect(await asksToLeave(page)).toBe(true);
    await page.getByRole("button", { name: "Copy link" }).click();
    await expect.poll(() => asksToLeave(page)).toBe(false);

    const locked = await readyToShare(context, browserName, file);
    await locked.locator("#password-on").check();
    await shared(locked);
    await locked.getByRole("button", { name: "Copy link" }).click();
    expect(await asksToLeave(locked)).toBe(true);
    await locked.getByRole("button", { name: "Copy password" }).click();
    await expect.poll(() => asksToLeave(locked)).toBe(false);
  } finally {
    await context.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a window that keeps nothing says that the files can't be deleted early, and shares them all the same", async ({
  browser,
  browserName,
}) => {
  const disk = makeFiles();
  const context = await browser.newContext({ baseURL: BASE });
  await context.addInitScript(() => {
    const kept = localStorage;
    const setItem = Storage.prototype.setItem.bind(sessionStorage);
    Storage.prototype.setItem = function (key, value) {
      if (this === kept) throw new DOMException("", "QuotaExceededError");
      setItem(key, value);
    };
  });
  try {
    const page = await readyToShare(
      context,
      browserName,
      disk.path("two-m.txt"),
    );
    const { link } = await shared(page);
    await expect(page.locator(".inbox-card")).toContainText(
      "nobody can delete the files early",
    );
    await expect(
      page.getByRole("link", { name: /See or delete your files/ }),
    ).toHaveCount(0);
    const opened = await context.newPage();
    await opened.goto(link);
    await expect(opened.locator(".item-name")).toHaveText("two-m.txt");
  } finally {
    await context.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("each link opens only its own page: a share's no inbox or upload, an inbox's no shared files", async ({
  browser,
}) => {
  const disk = makeFiles();
  const context = await browser.newContext({ baseURL: BASE });
  const other = await browser.newContext({ baseURL: BASE });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await choose(page, { files: [disk.path("two-m.txt")] });
    const { link, id } = await shared(page);
    const secret = new URL(link).hash.slice(1);
    const { linkKey } = requesterKeys(fromBase64url(secret, 32));
    const opened = await other.newPage();
    await opened.goto(`${BASE}/r/${id}#${toBase64url(linkKey)}`);
    await expect(opened.locator("h1")).toHaveText("This request is closed");
    await expect(opened.locator(".drop")).toHaveCount(0);
    await opened.goto(`${BASE}/o/${id}#${secret}`);
    await expect(opened.locator("h1")).toHaveText("This isn't an inbox link");
    expect(await opened.evaluate(() => localStorage.getItem("inboxes"))).toBe(
      null,
    );
    await opened.goto(link); // positive control: the link itself opens
    await expect(opened.locator(".item-name")).toHaveText("two-m.txt");

    await page.goto("/ask");
    await page.locator("button.ask").click();
    const inbox = (await page.locator("#inbox-link").textContent()) ?? "";
    await opened.goto(inbox.replace("/o/", "/s/"));
    await expect(opened.locator("h1")).toHaveText("This link doesn't work");
    await opened.goto(inbox); // positive control
    await expect(opened.locator("h1")).toHaveText("Your inbox");
  } finally {
    await context.close();
    await other.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a file with one download is off once it is used, and a name that turns its own text around is shown as it is saved", async ({
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const { context, close } = await requesterBrowser(playwright[browserName]);
  try {
    const page = await context.newPage();
    await page.goto("/");
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles({
        name: "invoice\u202Efdp.exe",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("not a document"),
      });
    await page
      .locator("fieldset", { hasText: "Downloads per file" })
      .locator("label", { hasText: /^1$/ })
      .click();
    const { link } = await shared(page);
    await expect(page.locator(".side .lede")).toContainText("1 download");
    const opened = await context.newPage();
    await opened.goto(link);
    await expect(opened.locator(".item-name")).toHaveText("invoice_fdp.exe");
    await expect(opened.locator(".item-meta")).toContainText("1 download left");
    const saved = await download(opened, "Download");
    expect(saved.name).toBe("invoice_fdp.exe");
    await expect(opened.locator(".item-meta")).toContainText(
      "no downloads left",
    );
    await expect(
      opened.getByRole("button", { name: "Download", exact: true }),
    ).toBeDisabled();

    // With no limit, nothing is said of what is left.
    await page.goto("/");
    await choose(page, { files: [disk.path("two-m.txt")] });
    await page.getByText("No limit", { exact: true }).click();
    const free = await shared(page);
    await expect(page.locator(".side .lede")).toContainText(
      "no limit on downloads",
    );
    await opened.goto(free.link);
    await expect(opened.locator(".item-name")).toHaveText("two-m.txt");
    await expect(opened.locator(".item-meta")).not.toContainText("left");
  } finally {
    await close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("a large share tells whoever opens it on a phone that a computer works best", async ({
  playwright,
  browserName,
}) => {
  const disk = makeFiles();
  const { context, close } = await requesterBrowser(playwright[browserName]);
  try {
    const page = await context.newPage();
    await page.goto("/");
    await choose(page, { files: [disk.path("two-m.txt")] });
    const { link, id } = await shared(page);
    const note = page.getByText("Large download: a computer works best.");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(link);
    await expect(page.locator(".item-name")).toHaveText("two-m.txt");
    await expect(note).toHaveCount(0);

    // The same share, its file's card saying 2 GB: the page reads the size there.
    const keys = requesterKeys(fromBase64url(new URL(link).hash.slice(1)));
    const card = await sealCard(
      { name: "film.mov", path: "", type: "", size: 2 * 1024 ** 3 },
      new Uint8Array(1),
      senderKeys(keys.linkKey).uploadKey,
      await recipientOf(keys.identity),
    );
    await page.route(`**/api/requests/${id}/list`, async (route) => {
      const response = await route.fetch();
      const reply = (await response.json()) as { files: { card: string }[] };
      for (const file of reply.files) file.card = toBase64url(card);
      await route.fulfill({ response, json: reply });
    });
    await page.reload();
    await expect(page.locator(".item-meta")).toContainText("2 GB");
    await expect(note).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(note).toBeHidden();
  } finally {
    await close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test("reporting shared files sends what the share says, and never its key", async ({
  browser,
}) => {
  const disk = makeFiles();
  const sharer = await browser.newContext({ baseURL: BASE });
  const reporter = await browser.newContext({ baseURL: BASE });
  const sent = recordAll(reporter);
  try {
    const page = await sharer.newPage();
    await page.goto("/");
    await choose(page, { files: [disk.path("two-m.txt")] });
    await page.fill("#name", "Your bank");
    await page.fill("#message", "Open this and sign in.");
    const { link, id } = await shared(page);
    const tab = await reporter.newPage();
    await tab.goto(link);
    await tab.getByRole("link", { name: "Report these files" }).click();
    await expect(tab.locator("#report-link")).toHaveValue(link);
    await tab.getByText("Phishing or a scam").click();
    await tab.fill("#report-details", "It asks for my password.");
    const [posted] = await Promise.all([
      tab.waitForRequest(`**/api/requests/${id}/report`),
      tab.getByRole("button", { name: "Send report" }).click(),
    ]);
    await expect(
      tab.getByText("Thank you. Your report was sent."),
    ).toBeVisible();
    expect(JSON.parse(posted.postData() ?? "")).toEqual({
      reason: "phishing",
      details: "It asks for my password.",
      email: "",
      name: "Your bank",
      message: "Open this and sign in.",
    });
    const secret = new URL(link).hash.slice(1);
    const { linkKey } = requesterKeys(fromBase64url(secret, 32));
    for (const value of [secret, toBase64url(linkKey)])
      expect(sent.join("\n").includes(value)).toBe(false);
  } finally {
    await sharer.close();
    await reporter.close();
    rmSync(disk.root, { recursive: true, force: true });
  }
});
