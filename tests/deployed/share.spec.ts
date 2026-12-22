// Sharing on a deployed instance, through its own pages (D71): one link opens the file in another browser,
// and the browser that shared it deletes it. An instance whose bot check has real keys refuses automated
// browsers, so there a person shows it. Run with pnpm test:deployed.
//
// Seen failing on 2026-12-22, in Chromium, against a local server whose "Delete everything" deleted nothing.
import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { requesterBrowser } from "../browser/app.ts";
import { checkOrigin, checkToken, letIn, origin, test } from "./page.ts";

test("a file shared on the site opens in another browser with the link alone, and is gone once deleted", async ({
  page,
  playwright,
  browserName,
}) => {
  test.skip(
    checkOrigin !== undefined && checkToken === undefined,
    "only a person passes this instance's bot check",
  );
  const text = `shared ${crypto.randomUUID()}`;
  await page.goto(`${origin}/`);
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles({
    name: "shared.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
  await page.locator("label[for=expiresIn-600]").click(); // ends in 10 minutes
  await page.locator("button.send").click();
  const shown = page.locator("#share-link");
  await expect(shown).toBeVisible({ timeout: 30_000 });
  const link = (await shown.textContent()) ?? "";
  expect(link.startsWith(`${origin}/s/`)).toBe(true);

  const other = await requesterBrowser(playwright[browserName], {
    ignoreHTTPSErrors: process.env["DEPLOYED_LOCAL_CA"] === "1",
  });
  try {
    await letIn(other.context);
    const opened = await other.context.newPage();
    await opened.goto(link);
    await expect(opened.locator(".item-name")).toHaveText("shared.txt");
    const [saved] = await Promise.all([
      opened.waitForEvent("download"),
      opened.getByRole("button", { name: "Download", exact: true }).click(),
    ]);
    expect(readFileSync(await saved.path(), "utf8")).toBe(text);

    await page.goto(new URL(link).pathname.replace("/s/", `${origin}/m/`));
    await page.getByRole("button", { name: "Delete everything now" }).click();
    await page
      .getByRole("button", { name: "Delete everything", exact: true })
      .click();
    await expect(page.locator("h1")).toHaveText("Everything is deleted");
    await opened.goto(link);
    await expect(opened.locator("h1")).toHaveText("These files are gone");
  } finally {
    await other.close();
  }
});
