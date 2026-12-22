// Runs the unit tests. Node's runner passes when no file matches, which would hide deleted tests,
// so finding no test files is a failure here. --expose-gc is for the memory test. The storage and API
// tests need an S3-compatible store: a throwaway Garage server in Docker, stopped afterwards. The API
// tests then run again on D1, in a local Workers runtime (packages/server/test/helpers.ts). The Worker
// test serves the built pages, so `pnpm build` comes first.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { glob } from "node:fs/promises";
import { startGarage } from "./garage.ts";

const D1_RUN = [
  "packages/server/test/api.test.ts",
  "packages/server/test/claims.test.ts",
  "packages/server/test/sweep.test.ts",
  "packages/server/test/safeguards.test.ts",
  "packages/server/test/rate.test.ts",
  "packages/server/test/report-mail.test.ts",
  "packages/server/test/human.test.ts",
  "packages/server/test/takedown.test.ts",
  "packages/server/test/shares.test.ts",
  "packages/server/test/held.test.ts",
  "packages/server/test/notices.test.ts",
];

const files: string[] = [];
for await (const file of glob("packages/*/test/**/*.test.ts")) files.push(file);
if (files.length === 0) {
  console.error("test:unit: no test files found");
  process.exit(1);
}
if (!existsSync("packages/web/dist/index.html")) {
  console.error(
    "test:unit: run pnpm build first (the Worker test serves the pages)",
  );
  process.exit(1);
}
const garage = await startGarage();
// Wrangler, which runs the Worker and D1 here, sends no usage data.
const env = { ...process.env, ...garage.env, WRANGLER_SEND_METRICS: "false" };
let status: number;
try {
  const all = spawnSync(process.execPath, ["--expose-gc", "--test", ...files], {
    stdio: "inherit",
    env,
  });
  console.log("\ntest:unit: the API tests again, on D1\n");
  const d1 = spawnSync(process.execPath, ["--test", ...D1_RUN], {
    stdio: "inherit",
    env: { ...env, SQL_BACKEND: "d1" },
  });
  status = Math.max(all.status ?? 1, d1.status ?? 1);
} finally {
  garage.stop();
}
process.exit(status);
