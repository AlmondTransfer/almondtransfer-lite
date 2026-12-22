// The Docker image (docs/SELF-HOSTING.md), built from this checkout and run as compose.yaml runs it, on
// this machine only: the app at https://localhost:8443, its files at https://localhost:8444
// (selfhost/compose.test.yaml). It checks that:
//   1. a wrong DOMAIN stops the container, saying why
//   2. it starts, sets up its storage, and serves the page with the files' address in its policy
//      A request for "//" does not stop it. Seen failing on 2026-12-21 with the image 1.0.0, whose app
//      ended at one
//   3. pnpm test:deployed passes against it in three browsers: the pages, a transfer through its storage,
//      and the storage's CORS rule
//   4. a forged X-Forwarded-For makes no new visitor: the per-visitor limit still refuses. Seen failing on
//      2026-12-18 with Caddy trusting private addresses (trusted_proxies static private_ranges): every
//      forged address then counted as a new visitor
//   5. after a restart it keeps its keys and files, and a transfer works; then selfhost/takedown.ts,
//      run inside it, ends a request at once; and it locks one, and saves a copy of its file from the
//      image's own storage, unchanged (D73)
//   6. the app's own key cannot change its bucket's rules. Seen failing on 2026-12-18 with the key given
//      owner rights in selfhost/setup.ts: the rules were then set
//   7. if its storage stops, the container stops, and Docker starts it again
//   8. set to use a bucket elsewhere, it starts without its own storage, its page's policy naming that
//      bucket. A transfer through a bucket elsewhere is not tested here: this machine has none.
// Then it removes the container and its data. Run with pnpm test:compose. CI's image workflow runs it on
// the image its build job made, loaded as almondtransfer-lite:test, with COMPOSE_TEST_IMAGE=loaded: it
// then builds nothing (D66).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encryptBody,
  newSecret,
  ownerTokenHash,
  recipientOf,
  requesterKeys,
  sealCard,
  sealNote,
  senderKeys,
  toBase64url,
} from "../packages/crypto/src/index.ts";

const APP = "https://localhost:8443";
const FILES = "https://localhost:8444";
const SERVICE = "almondtransfer";
const COMPOSE = [
  "compose",
  "-p",
  "almond-compose-test",
  "-f",
  "compose.yaml",
  "-f",
  "selfhost/compose.test.yaml",
];

/** Runs a command and returns what it printed. */
function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")}: exit ${String(result.status)}\n${result.stderr}`,
    );
  return result.stdout.trim();
}
/** Runs a command, showing what it prints. */
function show(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): void {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")}: exit ${String(result.status)}`,
    );
}
const compose = (...args: string[]) => run("docker", [...COMPOSE, ...args]);
const inside = (...args: string[]) => compose("exec", "-T", SERVICE, ...args);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function check(what: string): void {
  console.log(`ok: ${what}`);
}

const dir = mkdtempSync(join(tmpdir(), "almond-compose-"));
const caFile = join(dir, "root.crt");
let ca = "";

/** An HTTPS call that trusts the container's own certificate authority. */
function call(
  url: string,
  method = "GET",
  headers: Record<string, string> = {},
  body: string | Uint8Array = "",
): Promise<{ status: number; body: string; etag: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, headers, ca }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          body: text,
          etag: response.headers.etag ?? "",
        });
      });
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

/** Waits for the page, then returns it. */
async function ready(): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      compose(
        "cp",
        `${SERVICE}:/data/caddy/pki/authorities/local/root.crt`,
        caFile,
      );
      ca = readFileSync(caFile, "utf8");
      const page = await call(`${APP}/`);
      if (page.status === 200) return page.body;
    } catch (error) {
      if (attempt === 120) throw error;
    }
    await sleep(500);
  }
}

function deployedTests(...args: string[]): void {
  show("pnpm", ["test:deployed", ...args], {
    ...process.env,
    DEPLOYED_ORIGIN: APP,
    DEPLOYED_LOCAL_CA: "1",
    DEPLOYED_IMAGE: "1",
    NODE_EXTRA_CA_CERTS: caFile,
    S3_ENDPOINT: FILES,
    S3_REGION: "garage",
    S3_BUCKET: "almondtransfer",
    S3_ACCESS_KEY_ID: inside("cat", "/data/keys/s3_access_key_id"),
    S3_SECRET_ACCESS_KEY: inside("cat", "/data/keys/s3_secret_access_key"),
  });
}

try {
  compose("down", "-v", "--remove-orphans");
  const loaded = process.env["COMPOSE_TEST_IMAGE"] === "loaded";
  if (loaded) run("docker", ["image", "inspect", "almondtransfer-lite:test"]);
  else show("docker", [...COMPOSE, "build"]);

  const wrong = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "-e",
      "DOMAIN=https://example.com",
      "almondtransfer-lite:test",
    ],
    { encoding: "utf8" },
  );
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /DOMAIN must be a domain name/);
  check("a wrong DOMAIN stops the container, saying why");

  compose("up", "-d", ...(loaded ? ["--no-build"] : []));
  const page = await ready();
  assert.ok(page.includes(`connect-src 'self' ${FILES};`), "the page's policy");
  assert.ok(!page.includes("bucket.invalid"));
  check("it starts and serves the page, its policy naming the files' address");

  const container = compose("ps", "-q", SERVICE);
  const startedAt = () =>
    run("docker", ["inspect", "--format", "{{.State.StartedAt}}", container]);
  const since = startedAt();
  await call(`${APP}//`).catch(() => undefined); // whatever is answered, it must still run
  await sleep(1000);
  assert.equal((await call(`${APP}/`)).status, 200);
  assert.equal(startedAt(), since, "it started again");
  check("a request for // does not stop it");

  deployedTests();
  check("the deployed tests pass against it");

  // The per-visitor limit for asking is 10 a minute; the deployed tests may have used some of it.
  const statuses: number[] = [];
  for (let i = 0; i < 11 && !statuses.includes(429); i++) {
    const answer = await call(
      `${APP}/api/requests`,
      "POST",
      {
        "content-type": "application/json",
        "x-forwarded-for": `203.0.113.${String(i)}`,
      },
      "{}",
    );
    statuses.push(answer.status);
    if (answer.status === 429) assert.match(answer.body, /too-many-tries/);
  }
  assert.ok(
    statuses.includes(400),
    `a call reached the API: ${statuses.join(" ")}`,
  );
  assert.ok(statuses.includes(429), `refused: ${statuses.join(" ")}`);
  check("a forged X-Forwarded-For makes no new visitor");

  const keyId = inside("cat", "/data/keys/s3_access_key_id");
  compose("restart");
  await ready();
  assert.equal(inside("cat", "/data/keys/s3_access_key_id"), keyId);
  deployedTests("-g", "comes back");
  check("after a restart it keeps its keys and storage, and a transfer works");

  // A request made as the requester's browser makes one, then taken down from inside the container.
  const keys = requesterKeys(newSecret());
  const recipient = await recipientOf(keys.identity);
  const note = sealNote(
    { name: "Takedown test", message: "" },
    senderKeys(keys.linkKey).noteKey,
    recipient,
  );
  const post = async (path: string, body: unknown) => {
    const answer = await call(
      `${APP}/api/${path}`,
      "POST",
      { "content-type": "application/json" },
      JSON.stringify(body),
    );
    assert.ok([200, 201].includes(answer.status), `${path}: ${answer.body}`);
    return JSON.parse(answer.body) as Record<string, unknown>;
  };
  const newRequest = async () =>
    String(
      (
        await post("requests", {
          recipient,
          ownerTokenHash: toBase64url(ownerTokenHash(keys.ownerToken)),
          sealedNote: toBase64url(note),
          expiresIn: 600,
          maxBytes: 10 * 1024 ** 2,
          maxFiles: 1,
          downloadsPerFile: 1,
        })
      )["requestId"],
    );
  const open = await newRequest();
  assert.equal((await call(`${APP}/api/requests/${open}`)).status, 200);
  const said = inside(
    "node",
    "selfhost/takedown.ts",
    `${APP}/o/${open}#FRAGMENT-MARKER`,
  );
  assert.match(said, new RegExp(`^${open}: deleted `), said);
  assert.ok(!said.includes("FRAGMENT-MARKER"), said);
  assert.equal((await call(`${APP}/api/requests/${open}`)).status, 404);
  check("a takedown from inside the container ends the request at once");

  // One with a file, locked by the tool, and its file saved from Garage as it is.
  const locked = await newRequest();
  const plain = new Blob([new Uint8Array(1000).fill(7)]);
  const { ciphertext, header } = await encryptBody(plain.stream(), recipient);
  const encrypted = new Uint8Array(
    await new Response(ciphertext).arrayBuffer(),
  );
  const file = await post(`requests/${locked}/files`, {
    size: plain.size,
    deliveryId: toBase64url(new Uint8Array(16)),
  });
  const { fileId, uploadToken } = file as Record<string, string>;
  const { urls } = await post(`files/${String(fileId)}/parts`, {
    uploadToken,
    first: 1,
    count: 1,
  });
  const put = await call(
    String((urls as string[])[0]),
    "PUT",
    { "content-length": String(encrypted.length) },
    encrypted,
  );
  assert.equal(put.status, 200, put.body);
  const card = await sealCard(
    { name: "a", path: "", type: "", size: plain.size },
    await header,
    senderKeys(keys.linkKey).uploadKey,
    recipient,
  );
  await post(`files/${String(fileId)}/complete`, {
    uploadToken,
    etags: [put.etag],
    card: toBase64url(card),
  });
  const tool = (...args: string[]) =>
    inside("node", "selfhost/takedown.ts", locked, ...args);
  assert.match(tool("--hold"), /: locked for the police, /);
  assert.equal((await call(`${APP}/api/requests/${locked}`)).status, 404);
  assert.match(
    tool("--export", "/data/copy"),
    /saved its records and 1 files$/,
  );
  const [digest] = inside(
    "sha256sum",
    `/data/copy/${String(fileId)}.age`,
  ).split(" ");
  assert.equal(digest, createHash("sha256").update(encrypted).digest("hex"));
  assert.match(tool("--release"), /: deleted /);
  check("the tool locks a link, and saves its file as it is stored");

  const changed = spawnSync(
    "docker",
    [
      ...COMPOSE,
      "exec",
      "-T",
      "-e",
      `APP_ORIGIN=${APP}`,
      "-e",
      "S3_ENDPOINT=http://127.0.0.1:3900",
      "-e",
      "S3_REGION=garage",
      "-e",
      "S3_BUCKET=almondtransfer",
      SERVICE,
      "sh",
      "-c",
      "S3_ACCESS_KEY_ID=$(cat /data/keys/s3_access_key_id) S3_SECRET_ACCESS_KEY=$(cat /data/keys/s3_secret_access_key) node selfhost/setup.ts bucket",
    ],
    { encoding: "utf8" },
  );
  assert.equal(changed.status, 1, changed.stdout);
  assert.match(changed.stderr, /put bucket cors: status 403/);
  check("the app's own key cannot change its bucket's rules");

  const started = compose("ps", "--format", "{{.CreatedAt}} {{.Status}}");
  inside("pkill", "-x", "garage");
  for (let attempt = 0; ; attempt++) {
    await sleep(500);
    const logs = compose("logs", "--no-log-prefix", SERVICE);
    if (logs.includes("storage stopped")) break;
    if (attempt === 60) throw new Error("the container did not notice");
  }
  await ready();
  const restarts = run("docker", [
    "inspect",
    "--format",
    "{{.RestartCount}}",
    compose("ps", "-q", SERVICE),
  ]);
  assert.ok(Number(restarts) >= 1, `restarts: ${restarts} (${started})`);
  check(
    "when its storage stops, the container stops and Docker starts it again",
  );
  compose("down", "-v", "--remove-orphans");

  const elsewhere = run("docker", [
    "run",
    "-d",
    "--rm",
    "-p",
    "127.0.0.1:8443:8443",
    "-e",
    `APP_ADDRESS=${APP}`,
    "-e",
    "S3_ENDPOINT=https://bucket.example.test",
    "-e",
    "S3_BUCKET=b",
    "-e",
    "S3_ACCESS_KEY_ID=id",
    "-e",
    "S3_SECRET_ACCESS_KEY=secret",
    "almondtransfer-lite:test",
  ]);
  try {
    let own = "";
    for (let attempt = 0; own === ""; attempt++) {
      try {
        run("docker", [
          "cp",
          `${elsewhere}:/data/caddy/pki/authorities/local/root.crt`,
          caFile,
        ]);
        ca = readFileSync(caFile, "utf8");
        const answer = await call(`${APP}/`);
        if (answer.status === 200) own = answer.body;
      } catch (error) {
        if (attempt === 120) throw error;
        await sleep(500);
      }
    }
    assert.ok(own.includes("connect-src 'self' https://bucket.example.test;"));
    const processes = run("docker", ["exec", elsewhere, "ps", "-o", "args"]);
    assert.match(processes, /caddy run/);
    assert.doesNotMatch(processes, /garage/);
  } finally {
    spawnSync("docker", ["rm", "--force", elsewhere], { stdio: "ignore" });
  }
  check("set to use a bucket elsewhere, it runs without its own storage");
} finally {
  spawnSync("docker", [...COMPOSE, "down", "-v", "--remove-orphans"], {
    stdio: "ignore",
  });
  rmSync(dir, { recursive: true, force: true });
}
