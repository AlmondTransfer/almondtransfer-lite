// The terms of service and the privacy notice (D56), on the instance whose pages name its operator
// (CHECKED, built by scripts/test-browser.ts with tests/browser/operator.ts), and on one without (4173),
// which shows neither.
//
// Seen failing on 2026-12-18, in three engines: with the footer's links shown on every instance ("no
// terms"); with the pages drawn without an operator ("no terms": the page broke); with the notice
// keeping rows a day longer than the plan ("name who runs it"); with the build leaving the operator
// out ("name who runs it"); and with a name ending in a full stop followed by another ("name who runs
// it"). On 2026-12-25, with shared files given the inbox's time, in each of the two ("name who runs it").
import { expect, test, type Page } from "@playwright/test";
import { defaultPlan } from "../../packages/server/src/plan.ts";
import { OPERATOR } from "./operator.ts";

const CHECKED = "http://127.0.0.1:4174";
const PLAIN = "http://127.0.0.1:4173";
const days = (n: number) => `${String(n)} days`;

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
}

test("the terms and privacy notice name who runs it, with the service's own numbers", async ({
  page,
}) => {
  await open(page, `${CHECKED}/`);
  const foot = page.locator("footer");
  await expect(foot.getByRole("link", { name: "Terms" })).toHaveAttribute(
    "href",
    "/terms",
  );
  await expect(foot.getByRole("link", { name: "Privacy" })).toHaveAttribute(
    "href",
    "/privacy",
  );

  await open(page, `${CHECKED}/terms`);
  await expect(page.locator("h1")).toHaveText("Terms of service");
  const terms = page.locator("main");
  await expect(terms).toContainText(`It's run by ${OPERATOR.name} ("we")`);
  await expect(terms).toContainText(`governed by the laws of ${OPERATOR.law}.`);
  await expect(terms).toContainText(
    `at most ${days(Math.max(...defaultPlan.share.expiresIn) / 86400)} after you share them, and those sent to you at most ${days(Math.max(...defaultPlan.expiresIn) / 86400)} after they arrive`,
  );
  await expect(terms).toContainText("the service at 127.0.0.1.");
  await expect(terms.locator(`a[href="mailto:${OPERATOR.abuse}"]`)).toHaveText(
    OPERATOR.abuse,
  );
  await expect(
    terms.locator(`a[href="mailto:${OPERATOR.privacy}"]`),
  ).toHaveText(OPERATOR.privacy);

  await open(page, `${CHECKED}/privacy`);
  await expect(page.locator("h1")).toHaveText("Privacy notice");
  const notice = page.locator("main");
  // The name ends with a full stop, which ends the sentence too: never two.
  expect(OPERATOR.name.endsWith(".")).toBe(true);
  await expect(notice).toContainText(
    `Almond Transfer Lite at 127.0.0.1 is run by ${OPERATOR.name} Questions or requests:`,
  );
  await expect(notice).toContainText(
    `for ${days(defaultPlan.keepRowsDays)} after it ends`,
  );
  await expect(notice).toContainText(
    `at most ${days(Math.max(...defaultPlan.share.expiresIn) / 86400)} after you share them or ${days(Math.max(...defaultPlan.expiresIn) / 86400)} after they arrive in your inbox`,
  );
  await expect(notice).toContainText(
    `We keep them ${days(defaultPlan.keepReportsDays)}.`,
  );
  await expect(notice).toContainText("Cloudflare's bot check (Turnstile)");
  await expect(
    notice.locator(`a[href="mailto:${OPERATOR.privacy}"]`).first(),
  ).toHaveText(OPERATOR.privacy);
});

test("an instance that names no operator has no terms or privacy notice", async ({
  page,
}) => {
  await open(page, `${PLAIN}/`);
  const foot = page.locator("footer");
  // Positive control: the footer is drawn.
  await expect(foot.getByRole("link", { name: "How it works" })).toBeVisible();
  await expect(foot.getByRole("link", { name: "Terms" })).toHaveCount(0);
  await expect(foot.getByRole("link", { name: "Privacy" })).toHaveCount(0);
  for (const path of ["/terms", "/privacy"]) {
    await open(page, `${PLAIN}${path}`);
    await expect(page.locator("h1")).toHaveText("Not found");
  }
});
