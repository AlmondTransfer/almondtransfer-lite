// The links page of a request, in its order; the buttons that write an email with the link to share; and the
// emails an owner can ask for when files arrive (DECISIONS D75, D76). The app's server posts its emails to
// tests/browser/mailbox.ts. That an email comes once files arrive is packages/server/test/notices.test.ts's.
//
// Seen failing on 2026-12-22, in Chromium, each against its own break: the inbox link in the email; bare line
// breaks; the subject not escaped; the email opened in this tab; the button calling the server; emailing a
// share's link not counted as taking it; the password told in the email; asking for emails not enough to
// leave, and enough where the browser keeps nothing; emails turned on by opening the link alone; the stop
// link turning them on; a second stop saying nothing; the form shown where no email is sent; and the words
// about it on every instance, or on none. For the inbox link emailed to oneself: the link to share in it; the
// address not escaped, or taken half typed; the inbox link sent to the server; the password told; no word on
// where to look for it; enough to leave where the browser keeps nothing, and never enough. For the inbox
// link saved as a file: the link to share, or the password, in it; the link sent to the server; the name not
// made safe; no mark of UTF-8; the password counted as saved; enough to leave where the browser keeps
// nothing, and never enough; and the email's words saying "file". For the words others get: a file's name; the
// link said to be enough where there is a password. For the page after confirming: no way to the inbox.
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { asksToLeave, recordAll } from "./app.ts";

const MAILBOX = "http://127.0.0.1:4175/";
const PLAIN = "http://127.0.0.1:4173";
const CHECKED = "http://127.0.0.1:4174";

let made = 0;
/** An address of its own for each test, in each browser. */
const address = (browserName: string) =>
  `ada-${browserName}-${String(process.pid)}-${String(++made)}@example.com`;

/** The emails sent to an address so far, their text. */
async function mailTo(to: string): Promise<string[]> {
  const kept = await fetch(`${MAILBOX}?to=${encodeURIComponent(to)}`);
  return ((await kept.json()) as { text: string }[]).map(({ text }) => text);
}

async function ask(page: Page, name = "", message = "") {
  await page.goto("/ask");
  await page.locator("#name").fill(name);
  await page.locator("#message").fill(message);
  await page.locator("button.ask").click();
  const inbox = await page.locator("#inbox-link").textContent();
  const share = await page.locator("#share-link").textContent();
  if (!share || !inbox) throw new Error("no links");
  return { share, inbox };
}

/** The email a button writes: Email the link's, unless it is named. */
async function written(page: Page, name = "Email the link") {
  const link = page.getByRole("link", { name });
  const href = (await link.getAttribute("href")) ?? "";
  // Every character that would end or change a field of the address is escaped in both.
  const [, to, subject, body] =
    /^mailto:([^?&#=]*)\?subject=([^?&#=]+)&body=([^?&#=]+)$/.exec(href) ?? [];
  if (subject === undefined || body === undefined)
    throw new Error(`not an email: ${href}`);
  return {
    link,
    to,
    subject: decodeURIComponent(subject),
    body: decodeURIComponent(body),
  };
}

const signUp = async (page: Page, email: string) => {
  await page.getByLabel("Your email address").fill(email);
  await page.getByRole("button", { name: "Confirm email" }).click();
};

test("a request's links: the inbox to save comes first, then the link to share", async ({
  page,
}) => {
  const { share, inbox } = await ask(page);
  await expect(page.locator("h1")).toHaveText(
    "Save your inbox link, then share the other one.",
  );
  const cards = page.locator("main section");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator("h2")).toHaveText("Your inbox link");
  await expect(cards.nth(0).locator(".tag")).toHaveText("1 · Keep private");
  await expect(cards.nth(0).locator(".linktext")).toHaveText(inbox);
  await expect(cards.nth(0).getByLabel("Your email address")).toBeVisible();
  await expect(cards.nth(1).locator("h2")).toHaveText("Link to share");
  await expect(cards.nth(1).locator(".tag")).toHaveText("2 · Share");
  await expect(cards.nth(1).locator(".linktext")).toHaveText(share);
  await expect(page.locator(".steps li")).toHaveText([
    /^Save the first link\./,
    /^Share the second link\./,
  ]);
});

test("Email the link writes the link to share into an email, never the inbox link, and sends nothing itself", async ({
  page,
  context,
}) => {
  const seen = recordAll(context);
  const { share, inbox } = await ask(
    page,
    "Q4 & Q5 #receipts?",
    "First line.\nSecond = 100%",
  );
  const { link, to, subject, body } = await written(page);
  expect(to).toBe("");
  expect(subject).toBe("Files I need from you: Q4 & Q5 #receipts?");
  expect(body.split("\r\n")).toContain(share); // on a line of its own, so mail programs link all of it
  expect(body).toContain("First line.\r\nSecond = 100%");
  expect(body).not.toMatch(/[^\r]\n/);
  expect(body).toMatch(/stops working on .+\d/);
  expect(body).not.toContain(new URL(inbox).hash.slice(1));

  // It opens away from this page, which stays, and still asks for the inbox link to be saved.
  await expect(link).toHaveAttribute("target", "_blank");
  await page.evaluate(() => {
    document.addEventListener("click", (event) => {
      event.preventDefault(); // no mail program here
    });
  });
  const before = seen.length;
  await link.click();
  expect(await asksToLeave(page)).toBe(true);
  expect(before).toBeGreaterThan(0);
  expect(seen.slice(before)).toEqual([]);
});

test("Email the link on shared files: the link is taken, and a password is named but not told", async ({
  page,
}) => {
  const file = {
    name: "passport.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("x"),
  };
  const share = async (password: boolean) => {
    await page.goto("/");
    await page.locator("#name").fill("Lease papers");
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles(file);
    if (password) await page.locator("#password-on").check();
    await page.locator("button.send").click();
    await expect(page.locator("#share-link")).toBeVisible();
    await page.evaluate(() => {
      document.addEventListener("click", (event) => {
        if ((event.target as Element).closest(".email-btn"))
          event.preventDefault();
      });
    });
    return (await page.locator("#share-link").textContent()) ?? "";
  };
  const link = await share(false);
  const open = await written(page);
  expect(open.subject).toBe(`I've shared "Lease papers" with you`);
  expect(open.body.split("\r\n")).toContain(link);
  expect(open.body).toContain("I've shared a file with you.");
  expect(open.body).toContain("anyone who has it can open what's inside");
  expect(open.body).not.toMatch(/passport|password/);
  expect(await asksToLeave(page)).toBe(true);
  await open.link.click();
  expect(await asksToLeave(page)).toBe(false);

  await share(true);
  const locked = await written(page);
  const password = await page.locator("#share-password").inputValue();
  expect(password.length).toBeGreaterThan(11);
  expect(locked.body).toContain("You'll need a password to open the link.");
  expect(locked.body).not.toContain(password);
  expect(locked.body).not.toContain("anyone who has it can open"); // not without the password
  await locked.link.click();
  expect(await asksToLeave(page)).toBe(true); // the password is still to be saved
});

test("Email it to myself writes the inbox link to its owner, through their own mail program only", async ({
  page,
  context,
}) => {
  const seen = recordAll(context);
  const { inbox, share } = await ask(page, "Q4 receipts");
  const secret = new URL(inbox).hash.slice(1);
  const mine = await written(page, "Email it to myself");
  expect(mine.to).toBe("");
  expect(mine.subject).toBe("My inbox link: Q4 receipts");
  expect(mine.body.split("\r\n")).toContain(inbox);
  expect(mine.body).toContain("Keep it private.");
  expect(mine.body).not.toContain(new URL(share).hash.slice(1));
  // With the address typed for the other emails, once it is one.
  const box = page.getByLabel("Your email address");
  await box.fill("ada+a&b@");
  expect((await written(page, "Email it to myself")).to).toBe("");
  await box.fill("ada+a&b@example.com");
  expect((await written(page, "Email it to myself")).to).toBe(
    "ada%2Ba%26b@example.com",
  );
  await page.evaluate(() => {
    document.addEventListener("click", (event) => {
      event.preventDefault();
    });
  });
  expect(await asksToLeave(page)).toBe(true);
  await mine.link.click();
  expect(await asksToLeave(page)).toBe(false);
  expect(seen.length).toBeGreaterThan(0); // positive control: calls are recorded
  expect(seen.join("\n")).not.toContain(secret);

  // On a browser that never saw it, the email from us leads here, which says where to look.
  const elsewhere = await context.browser()?.newPage();
  if (!elsewhere) throw new Error("no browser");
  await elsewhere.goto(PLAIN + new URL(inbox).pathname);
  await expect(elsewhere.locator("main")).toContainText(
    "search your mail or files for \u201cMy inbox link\u201d",
  );
  await elsewhere.goto("about:blank");
  await elsewhere.goto(inbox);
  await expect(elsewhere.locator("h1")).toHaveText("Q4 receipts");
  await elsewhere.close();

  // With a password, the email says so, and never which.
  await page.goto("/ask");
  await page.locator("#password-on").check();
  await page.locator("button.ask").click();
  const locked = await written(page, "Email it to myself");
  const password = await page.locator("#inbox-password").inputValue();
  expect(password.length).toBeGreaterThan(11);
  expect(locked.body).toContain(
    "It also needs your password, which is not in this email.",
  );
  expect(locked.body).not.toContain(password);
});

test("Save as file saves the inbox link, and sends nothing", async ({
  page,
  context,
}) => {
  const seen = recordAll(context);
  const saved = async () => {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Save as file" }).click(),
    ]);
    return {
      name: download.suggestedFilename(),
      text: await readFile(await download.path(), "utf8"),
    };
  };
  const { inbox, share } = await ask(page, "Q4: receipts/2026.");
  expect(await asksToLeave(page)).toBe(true);
  const before = seen.length;
  const file = await saved();
  // Browsers replace the ":" and "/" themselves; the last "." is ours to remove.
  expect(file.name).toBe("My inbox link - Q4_ receipts_2026.txt");
  expect(file.text.startsWith("\ufeffThis link opens your inbox")).toBe(true);
  expect(file.text.split("\r\n")).toContain(inbox);
  expect(file.text).toContain("Keep it private.");
  expect(file.text).not.toContain(new URL(share).hash.slice(1));
  expect(await asksToLeave(page)).toBe(false);
  expect(before).toBeGreaterThan(0); // positive control: calls are recorded
  expect(seen.join("\n")).not.toContain(new URL(inbox).hash.slice(1));

  // With a password, the file says so, and never which.
  await page.goto("/ask");
  await page.locator("#password-on").check();
  await page.locator("button.ask").click();
  const password = await page.locator("#inbox-password").inputValue();
  expect(password.length).toBeGreaterThan(11);
  const locked = await saved();
  expect(locked.name).toBe("My inbox link.txt");
  expect(locked.text).toContain(
    "It also needs your password, which is not in this file.",
  );
  expect(locked.text).not.toContain(password);
  expect(await asksToLeave(page)).toBe(true); // the password is still to be saved
});

test("an owner asks for emails, turns them on from the first one, and stops them", async ({
  page,
  context,
  browserName,
}) => {
  const seen = recordAll(context);
  const { inbox } = await ask(page, "Q4 receipts");
  const id = new URL(inbox).pathname.slice(3);
  const said = page.locator(".notify [role=status]");

  await expect(page.locator(".notify")).toContainText(
    "This only tells you when someone sends a file. You still have to save your inbox link, or email it to yourself.",
  );
  await signUp(page, "ada@example");
  await expect(said).toHaveText(
    "That doesn't look like an email address. Check it and try again.",
  );
  expect(await asksToLeave(page)).toBe(true);

  const to = address(browserName);
  expect(await mailTo(to)).toEqual([]);
  await signUp(page, to);
  await expect(said).toHaveText(
    `We sent an email to ${to}. Press the button in it to confirm.`,
  );
  // The emails lead back to this browser, which remembers the inbox: it no longer asks.
  expect(await asksToLeave(page)).toBe(false);
  const [mail, ...others] = await mailTo(to);
  expect(others).toEqual([]);
  expect(mail).not.toContain("receipts"); // not "Q4", which its random link can hold
  expect(mail).not.toContain(new URL(inbox).hash.slice(1));
  expect(seen.join("\n")).toContain(to); // positive control: the recording holds what was sent
  expect(seen.join("\n")).not.toContain(new URL(inbox).hash.slice(1));

  const link = /^http:\/\/127\.0\.0\.1:4173\/e\/\S+$/m.exec(mail ?? "")?.[0];
  if (link === undefined) throw new Error(`no link: ${mail ?? ""}`);
  const [address_, token = ""] = link.split("#");
  expect(address_).toBe(`${PLAIN}/e/${id}`);

  // Opening the link does nothing by itself, as mail programs open links to check them.
  const opened = await context.newPage();
  const calls: string[] = [];
  opened.on("request", (request) => {
    if (request.url().includes("/api/")) calls.push(request.url());
  });
  await opened.goto(link);
  await expect(opened.locator("h1")).toHaveText("Confirm your email");
  expect(opened.url()).toBe(address_); // the token is gone from the address bar
  expect(calls).toEqual([]);
  await opened.getByRole("button", { name: "Confirm my email" }).click();
  await expect(opened.locator("h1")).toHaveText("You're all set");
  expect(calls).toEqual([`${PLAIN}/api/requests/${id}/email/answer`]);
  await expect(
    opened.getByRole("link", { name: "Open your inbox" }),
  ).toHaveAttribute("href", `/o/${id}`);

  const stop = `${address_ ?? ""}#stop.${token}`;
  for (const title of ["You won't get any more", "These emails are off"]) {
    await opened.goto("/how");
    await opened.goto(stop);
    await expect(opened.locator("h1")).toHaveText("Stop these emails?");
    await opened.getByRole("button", { name: "Stop these emails" }).click();
    await expect(opened.locator("h1")).toHaveText(title);
  }
  await opened.goto("/how");
  await opened.goto(address_ ?? "");
  await expect(opened.locator("h1")).toHaveText("Open the link again");
});

test("where the browser keeps nothing, no email or file stands in for copying the link", async ({
  page,
  browserName,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error("no storage");
    };
  });
  await ask(page);
  await page.evaluate(() => {
    document.addEventListener("click", (event) => {
      if ((event.target as Element).closest(".email-btn"))
        event.preventDefault();
    });
  });
  await page.getByRole("link", { name: "Email it to myself" }).click();
  expect(await asksToLeave(page)).toBe(true);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save as file" }).click();
  await download;
  expect(await asksToLeave(page)).toBe(true);
  await signUp(page, address(browserName));
  await expect(page.locator(".notify [role=status]")).toContainText(
    "Press the button in it to confirm.",
  );
  expect(await asksToLeave(page)).toBe(true);
});

test("emails are offered only where the server says it sends them", async ({
  page,
}) => {
  await ask(page);
  await expect(page.locator(".notify")).toBeVisible(); // positive control
  await page.route("**/api/requests", async (route) => {
    const reply = await route.fetch();
    const body = (await reply.json()) as { emails: boolean };
    expect(body.emails).toBe(true);
    await route.fulfill({
      response: reply,
      json: { ...body, emails: false },
    });
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await ask(page);
  await expect(page.locator("#share-link")).toBeVisible();
  await expect(page.locator(".notify")).toHaveCount(0);
});

test("the pages that explain it speak of these emails only on an instance built to send them", async ({
  page,
}) => {
  const words = async (url: string) => {
    await page.goto(url);
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    return (await page.locator("main").textContent()) ?? "";
  };
  const question = "Can I get an email when files arrive?";
  const seen = "If you ask for an email when files arrive, we see your address";
  expect(await words(`${CHECKED}/faq`)).toContain(question);
  expect(await words(`${CHECKED}/how`)).toContain(seen);
  const notice = await words(`${CHECKED}/privacy`);
  expect(notice).toContain("Your email address, if you ask for an email");
  expect(notice).toContain("Cloudflare also sends the emails");
  const plain = await words(`${PLAIN}/faq`);
  expect(plain).toContain("Can I send a link by email?"); // positive control
  expect(plain).not.toContain(question);
  const how = await words(`${PLAIN}/how`);
  expect(how).toContain("If someone reports a link, we see");
  expect(how).not.toContain(seen);
});
