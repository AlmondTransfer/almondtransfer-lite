import { defineConfig, devices } from "@playwright/test";

const port = 4173;
/** The app with the bot check on (scripts/test-browser.ts), its check page on localhost. */
const checkedPort = 4174;
/** Keeps the emails both send, for the tests to read (tests/browser/mailbox.ts). */
const mailPort = 4175;
const large = /large\.spec\.ts$/;

const environment = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

const mail = (appPort: number) => ({
  MAIL_URL: `http://127.0.0.1:${String(mailPort)}/`,
  MAIL_KEY: "test",
  MAIL_FROM: "notify@example.com",
  APP_ORIGIN: `http://127.0.0.1:${String(appPort)}`,
});

const settings = {
  HOST: "127.0.0.1",
  DATABASE: ":memory:",
  // Every test comes from one address, so the per-visitor limits are lifted here; the server
  // tests check them (packages/server/test/rate.test.ts).
  PLAN: JSON.stringify({
    requestsPerVisitorPerDay: 1_000_000,
    sharesPerVisitorPerDay: 1_000_000,
    emailsPerDay: 1_000_000,
    confirmsPerVisitorPerDay: 1_000_000,
    // For the test that reads the report page while its link is locked behind it (D73).
    holdReported: true,
    rates: {
      api: 1_000_000,
      ask: 1_000_000,
      file: 1_000_000,
      report: 1_000_000,
    },
  }),
};

export default defineConfig({
  testDir: "tests/browser",
  forbidOnly: Boolean(process.env["CI"]),
  retries: 0,
  reporter: process.env["CI"] ? "github" : "list",
  use: { baseURL: `http://127.0.0.1:${String(port)}` },
  // The app's Node server: the API, and the built app (`pnpm build` runs first in the gate) with the test
  // pages, from the directory and with the throwaway Garage that scripts/test-browser.ts sets up.
  webServer: [
    {
      command: "node tests/browser/mailbox.ts",
      env: { ...environment(), PORT: String(mailPort) },
      url: `http://127.0.0.1:${String(mailPort)}`,
      reuseExistingServer: false,
    },
    {
      command: "node packages/server/src/main.ts",
      env: {
        ...environment(),
        ...settings,
        ...mail(port),
        PORT: String(port),
      },
      url: `http://127.0.0.1:${String(port)}`,
      reuseExistingServer: false,
    },
    {
      command: "node packages/server/src/main.ts",
      env: {
        ...environment(),
        ...settings,
        ...mail(checkedPort),
        PORT: String(checkedPort),
        STATIC_DIR: process.env["CHECKED_STATIC_DIR"] ?? "",
        CHECK_DIR: process.env["CHECKED_CHECK_DIR"] ?? "",
        CHECK_HOST: `localhost:${String(checkedPort)}`,
        // Cloudflare's test secret that passes the test sitekey's token; its replies name example.com.
        TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
        TURNSTILE_HOSTNAME: "example.com",
      },
      url: `http://127.0.0.1:${String(checkedPort)}`,
      reuseExistingServer: false,
    },
  ],
  // The 5 GiB memory test runs on its own (pnpm test:large, one worker), so that it measures one browser.
  projects: [
    { name: "chromium", use: devices["Desktop Chrome"], testIgnore: large },
    { name: "firefox", use: devices["Desktop Firefox"], testIgnore: large },
    { name: "webkit", use: devices["Desktop Safari"], testIgnore: large },
    {
      name: "large-chromium",
      use: devices["Desktop Chrome"],
      testMatch: large,
    },
    {
      name: "large-firefox",
      use: devices["Desktop Firefox"],
      testMatch: large,
    },
    { name: "large-webkit", use: devices["Desktop Safari"], testMatch: large },
  ],
});
