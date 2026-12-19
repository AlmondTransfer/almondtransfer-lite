import { defineConfig, devices } from "@playwright/test";

// Tests against a deployed instance (tests/deployed), not part of the gate: pnpm test:deployed and then
// pnpm test:deployed:limits after every deploy, pnpm test:deployed:expiry (ten minutes) and
// pnpm test:deployed:large (the 5 GiB test) when what they test changes. They need DEPLOYED_ORIGIN and the
// instance's S3 settings (ARCHITECTURE.md, "Hosted infrastructure"). No server is started here.
const large = /large\.spec\.ts$/;
// Without a browser, one at a time: they call the API directly.
const limits = /limits\.spec\.ts$/;
const expiry = /expiry\.spec\.ts$/;
const apart = [large, limits, expiry];
// DEPLOYED_LOCAL_CA=1: the instance runs on this machine, as in the Docker setup's test
// (scripts/test-compose.ts). Its certificates come from a local authority, which the browsers then take.
// Chromium also needs leave to reach this machine from the test page, which Playwright serves itself.
const local = process.env["DEPLOYED_LOCAL_CA"] === "1";

export default defineConfig({
  testDir: "tests/deployed",
  forbidOnly: true,
  retries: 0,
  reporter: "list",
  use: { ignoreHTTPSErrors: local },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(local && { permissions: ["local-network-access"] }),
      },
      testIgnore: apart,
    },
    { name: "firefox", use: devices["Desktop Firefox"], testIgnore: apart },
    { name: "webkit", use: devices["Desktop Safari"], testIgnore: apart },
    { name: "limits", testMatch: limits, timeout: 5 * 60_000 },
    { name: "expiry", testMatch: expiry, timeout: 20 * 60_000 },
    {
      name: "large-chromium",
      use: devices["Desktop Chrome"],
      testMatch: large,
    },
  ],
});
