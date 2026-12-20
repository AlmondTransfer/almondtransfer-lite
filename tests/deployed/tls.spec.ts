// A deployed instance's connections take post-quantum key exchange in TLS (X25519MLKEM768: ML-KEM-768
// with X25519), as its How it works page says (D61): its pages, its check page and its bucket. Each host
// is offered that group alone, so a finished handshake means the host chose it. The Docker image does not
// say so, since its files may be kept in a bucket elsewhere: against it, the page is checked to be silent.
// Run with pnpm test:deployed.
//
// Seen failing on 2026-12-19: with S3_ENDPOINT set to a host that takes no post-quantum group
// (github.com, "refused"), and against a local instance built without the setting (the page said
// nothing).
import tls from "node:tls";
import { expect } from "@playwright/test";
import { checkOrigin, origin, setting, test } from "./page.ts";

const SAID =
  "Connections to this site and its storage also use post-quantum key exchange when your browser supports it.";
const local = process.env["DEPLOYED_LOCAL_CA"] === "1";

/** The group `url`'s host settles on when offered `group` alone, or "refused". */
function settles(url: URL, group: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host: url.hostname,
        port: Number(url.port || 443),
        servername: url.hostname,
        ecdhCurve: group,
        minVersion: "TLSv1.3",
      },
      () => {
        const info = socket.getEphemeralKeyInfo();
        resolve(info && "name" in info ? String(info.name) : "unknown");
        socket.end();
      },
    );
    socket.setTimeout(10_000, () => {
      resolve("timeout");
      socket.destroy();
    });
    socket.on("error", () => {
      resolve("refused");
    });
  });
}

test("the pages, the check page and the bucket take post-quantum key exchange, as How it works says", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "chromium",
    "the handshakes run in Node: one engine is enough",
  );
  await page.goto(`${origin}/how`);
  await expect(page.locator("main h2").first()).toBeVisible();
  if (local) {
    await expect(page.locator("main")).not.toContainText(SAID);
    return;
  }
  await expect(page.locator("main")).toContainText(SAID);
  const hosts = [origin, checkOrigin, setting("S3_ENDPOINT")]
    .filter((address) => address !== undefined)
    .map((address) => new URL(address));
  expect(hosts.length).toBe(checkOrigin === undefined ? 2 : 3);
  for (const url of hosts) {
    expect(await settles(url, "X25519MLKEM768"), url.host).toBe(
      "X25519MLKEM768",
    );
    // Positive control: a group the host does not take is refused, so the probe can tell.
    expect(await settles(url, "ffdhe2048"), url.host).toBe("refused");
  }
});
