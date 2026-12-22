// The client against the real server over HTTP and the throwaway Garage bucket (scripts/test-unit.ts).
// Node can read every header, so CORS is shown in the browser tests, not here.
//
// Seen failing on 2026-12-17, each break against the tests named:
// - openRequest accepting a note that does not open: "a substituted public key".
// - a card that fails its check not counted: "a file whose card fails its check".
// - one attempt per part: "tried again", "with a fresh link" and "keeps failing" (1 PUT, not 3).
// - part links renewed only when used up: "renewed before they expire" (a PUT refused as expired).
// - a 403 not retried: "with a fresh link".
// - a retry reusing the links already fetched: "with a fresh link" (an extra refused PUT). With a
//   one-part file this went unnoticed, so the test sends two parts.
// - no abort after a failure: "keeps failing" and "longer or shorter" (files left uploading).
// - a part's length not checked: "longer or shorter" (the bucket refused the part instead, so the
//   sender saw part-upload-failed, not size-mismatch).
// - the part count not checked at the end: "longer or shorter" (a stream ending a part early).
// Seen failing on 2026-12-18:
// - createRequest leaving the password out of the keys: "with a password" (the link alone listed).
// - the password sent in the address of the create call: "with a password" (found in a recorded URL).
// - createRequest without its length check: "shorter than 12 characters" (no rejection).
// - the bot check's token left out of the create call, of the first file's, and of the report: "bot
//   check" (each refused human-check-failed); and put in the create call's address: "bot check".
// Seen failing on 2026-12-21, all in "a share's files come back":
// - the manage token taken from the secret instead of made at random (the link's secret deleted it).
// - the share link holding the root, unmarked (with a password, the link alone would list the files).
// - createShare sending the secret along.
// - the password left out of a share's keys.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  bodySize,
  newSecret,
  passwordRoot,
  recipientOf,
  requesterKeys,
  sealCard,
  senderKeys,
  toBase64url,
} from "@almondtransfer-lite/crypto";
import { nodeHandler } from "@almondtransfer-lite/server/node";
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { rows, sql } from "@almondtransfer-lite/server/sql";
import { openSqlite } from "@almondtransfer-lite/server/sqlite";
import { s3Storage } from "@almondtransfer-lite/server/storage";
import {
  apiAt,
  ClientError,
  createRequest,
  createShare,
  deleteRequest,
  deleteShare,
  downloadFile,
  finishShare,
  listFiles,
  newDeliveryId,
  openRequest,
  privateLink,
  readPrivateFragment,
  removeShared,
  reportRequest,
  sendFile,
  shareLink,
  type Api,
  type FileLike,
} from "../src/index.ts";

const MiB = 1024 * 1024;
const db = openSqlite(":memory:");
let server: Server;
let api: Api;

function deps() {
  const read = (name: string) => {
    const value = process.env[name];
    if (!value)
      throw new Error(`${name} is not set: run the tests with pnpm test:unit`);
    return value;
  };
  const storage = s3Storage({
    endpoint: read("S3_ENDPOINT"),
    region: read("S3_REGION"),
    bucket: read("S3_BUCKET"),
    accessKeyId: read("S3_ACCESS_KEY_ID"),
    secretAccessKey: read("S3_SECRET_ACCESS_KEY"),
  });
  return { db, storage, plan: defaultPlan, now: Date.now };
}

before(async () => {
  server = createServer(nodeHandler(deps()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  api = apiAt(
    `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
  );
});
after(() => {
  server.close();
});

const choices = {
  name: "Q4 receipts",
  message: "Please send your files.",
  expiresIn: 3 * 24 * 60 * 60,
  maxBytes: 5 * 1024 ** 3,
  maxFiles: 50,
  downloadsPerFile: 5,
};

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536)
    crypto.getRandomValues(
      out.subarray(offset, Math.min(offset + 65536, length)),
    );
  return out;
}

const sending = () => ({ deliveryId: newDeliveryId(), path: "" });

function fileOf(
  bytes: Uint8Array<ArrayBuffer>,
  name = "file.bin",
  size = bytes.length,
): FileLike {
  return {
    name,
    type: "application/octet-stream",
    size,
    stream: () => new Blob([bytes]).stream(),
  };
}

const urlOf = (input: RequestInfo | URL) =>
  typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;

const readAll = async (stream: ReadableStream<Uint8Array>) =>
  new Uint8Array(await new Response(stream).arrayBuffer());

/** The largest file whose body fills exactly `parts` parts. */
function exactParts(parts: number): number {
  let size = parts * defaultPlan.partSize;
  while (bodySize(size) > parts * defaultPlan.partSize) size--;
  assert.equal(bodySize(size), parts * defaultPlan.partSize);
  return size;
}

test("files of every shape go up and come back", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  assert.deepEqual(opened.note, {
    name: choices.name,
    message: choices.message,
  });
  const sizes = [0, 1000, exactParts(2), exactParts(2) + 1];
  const contents = sizes.map(randomBytes);
  const parts: number[] = [];
  for (const [index, bytes] of contents.entries()) {
    const seen: number[] = [];
    let total = -1;
    await sendFile(api, opened, fileOf(bytes, `file-${String(index)}.bin`), {
      ...sending(),
      onProgress: (progress) => {
        seen.push(progress.uploaded);
        total = progress.total;
      },
    });
    // From nothing to everything, growing with each part.
    assert.equal(seen[0], 0);
    assert.equal(seen.at(-1), total);
    for (let i = 1; i < seen.length; i++)
      assert.ok((seen[i] ?? 0) > (seen[i - 1] ?? 0));
    parts.push(seen.length - 1);
  }
  assert.deepEqual(parts, [1, 1, 2, 3]); // one report as each part arrives

  const received = await listFiles(api, created.requestId, created.secret);
  assert.equal(received.failed, 0);
  assert.deepEqual(
    received.files.map((file) => [file.card.name, file.card.size]),
    sizes.map((size, index) => [`file-${String(index)}.bin`, size]),
  );
  for (const [index, file] of received.files.entries()) {
    const bytes = await readAll(await downloadFile(api, file, created.secret));
    assert.deepEqual(bytes, contents[index]);
  }
});

test("a substituted public key is refused before anything is sent (C4)", async () => {
  const created = await createRequest(api, choices);
  await openRequest(api, created.requestId, created.linkKey); // positive control
  const other = await recipientOf(requesterKeys(newSecret()).identity);
  await db.batch([
    sql(
      `UPDATE requests SET recipient = ? WHERE id = ?`,
      other,
      created.requestId,
    ),
  ]);
  await assert.rejects(
    openRequest(api, created.requestId, created.linkKey),
    (error) => error instanceof ClientError && error.code === "link-mismatch",
  );
});

test("a file whose card fails its check is counted, not listed", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  await sendFile(api, opened, fileOf(randomBytes(100)), sending());
  const before = await listFiles(api, created.requestId, created.secret);
  assert.deepEqual([before.files.length, before.failed], [1, 0]); // positive control

  // A card made without the request link's upload key (FORMAT.md section 4, C9).
  const stranger = senderKeys(requesterKeys(newSecret()).linkKey).uploadKey;
  const forged = await sealCard(
    { name: "forged.exe", path: "", type: "", size: 100 },
    new Uint8Array(1627),
    stranger,
    opened.recipient,
  );
  await db.batch([
    sql(
      `UPDATE files SET card = ? WHERE request_id = ?`,
      forged,
      created.requestId,
    ),
  ]);
  const after = await listFiles(api, created.requestId, created.secret);
  assert.deepEqual([after.files.length, after.failed], [0, 1]);
});

test("a part that fails to upload is tried again", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  let puts = 0;
  const flaky: Api = {
    base: api.base,
    fetch: (input, init) => {
      if (init?.method === "PUT" && ++puts === 1)
        return Promise.reject(new TypeError("fetch failed"));
      return fetch(input, init);
    },
  };
  const bytes = randomBytes(1000);
  await sendFile(flaky, opened, fileOf(bytes), sending());
  assert.equal(puts, 2);
  const [file] = (await listFiles(api, created.requestId, created.secret))
    .files;
  assert.ok(file);
  assert.deepEqual(
    await readAll(await downloadFile(api, file, created.secret)),
    bytes,
  );
});

// Two parts, so that reusing the links already fetched would send part 1 to part 2's link.
test("a part refused as expired is tried again with a fresh link", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  let puts = 0;
  let linkCalls = 0;
  const expiredOnce: Api = {
    base: api.base,
    fetch: (input, init) => {
      if (urlOf(input).endsWith("/parts")) linkCalls++;
      if (init?.method === "PUT" && ++puts === 1)
        return Promise.resolve(new Response(null, { status: 403 }));
      return fetch(input, init);
    },
  };
  const bytes = randomBytes(exactParts(1) + 1);
  await sendFile(expiredOnce, opened, fileOf(bytes), sending());
  assert.deepEqual({ puts, linkCalls }, { puts: 3, linkCalls: 2 });
  const [file] = (await listFiles(api, created.requestId, created.secret))
    .files;
  assert.ok(file);
  assert.deepEqual(
    await readAll(await downloadFile(api, file, created.secret)),
    bytes,
  );
});

test("part links are renewed before they expire", async () => {
  // A server whose part links last 4 s, and a sender that takes over 2 s per part: each part needs a new
  // link, and gets it without a refused attempt.
  const plan = { ...defaultPlan, partUrlSeconds: 4 };
  const short = createServer(nodeHandler({ ...deps(), plan }));
  await new Promise<void>((resolve) => short.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${String((short.address() as AddressInfo).port)}`;
    const shortApi = apiAt(base);
    const created = await createRequest(shortApi, choices);
    const opened = await openRequest(
      shortApi,
      created.requestId,
      created.linkKey,
    );
    const statuses: number[] = [];
    let linkCalls = 0;
    const slow: Api = {
      base,
      fetch: async (input, init) => {
        if (urlOf(input).endsWith("/parts")) linkCalls++;
        if (init?.method !== "PUT") return fetch(input, init);
        await new Promise((resolve) => setTimeout(resolve, 2200));
        const response = await fetch(input, init);
        statuses.push(response.status);
        return response;
      },
    };
    await sendFile(
      slow,
      opened,
      fileOf(randomBytes(exactParts(1) + 1)),
      sending(),
    );
    assert.deepEqual(
      { statuses, linkCalls },
      { statuses: [200, 200], linkCalls: 2 },
    );
  } finally {
    short.close();
  }
});

test("a part that keeps failing aborts the file and frees its place", async () => {
  const created = await createRequest(api, { ...choices, maxFiles: 1 });
  const opened = await openRequest(api, created.requestId, created.linkKey);
  let puts = 0;
  const broken: Api = {
    base: api.base,
    fetch: (input, init) => {
      if (init?.method === "PUT") {
        puts++;
        return Promise.reject(new TypeError("fetch failed"));
      }
      return fetch(input, init);
    },
  };
  await assert.rejects(
    sendFile(broken, opened, fileOf(randomBytes(1000)), sending()),
    (error) =>
      error instanceof ClientError && error.code === "part-upload-failed",
  );
  assert.equal(puts, 3);
  const states = await rows(
    db,
    sql(`SELECT state FROM files WHERE request_id = ?`, created.requestId),
  );
  assert.deepEqual(
    states.map((row) => row["state"]),
    ["aborted"],
  );
  await sendFile(api, opened, fileOf(randomBytes(10)), sending()); // the place is free again
});

test("a file longer or shorter than its size is refused and aborted", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  const cases: [actual: number, declared: number][] = [
    [2000, 1000],
    [1000, 2000],
    [16 * MiB + 1, 1000],
    [exactParts(1), exactParts(1) + 1], // the stream ends at a part boundary, a part early
  ];
  for (const [actual, declared] of cases) {
    await assert.rejects(
      sendFile(
        api,
        opened,
        fileOf(randomBytes(actual), "x", declared),
        sending(),
      ),
      (error) => error instanceof ClientError && error.code === "size-mismatch",
      `${String(actual)} bytes declared as ${String(declared)}`,
    );
  }
  const states = await rows(
    db,
    sql(`SELECT state FROM files WHERE request_id = ?`, created.requestId),
  );
  assert.deepEqual(
    states.map((row) => row["state"]),
    ["aborted", "aborted", "aborted", "aborted"],
  );
});

// Seen failing on 2026-12-18 with the stop signal ignored: the file was sent in full.
test("stopping a file mid-upload aborts it and frees its place", async () => {
  const created = await createRequest(api, { ...choices, maxFiles: 1 });
  const opened = await openRequest(api, created.requestId, created.linkKey);
  const stop = new AbortController();
  let puts = 0;
  const stopping: Api = {
    base: api.base,
    fetch: (input, init) => {
      if (init?.method === "PUT" && ++puts === 2) stop.abort();
      return fetch(input, init);
    },
  };
  await assert.rejects(
    sendFile(stopping, opened, fileOf(randomBytes(exactParts(2) + 1)), {
      ...sending(),
      signal: stop.signal,
    }),
    (error) => error instanceof ClientError && error.code === "stopped",
  );
  assert.equal(puts, 2); // the third part was never sent
  const states = await rows(
    db,
    sql(`SELECT state FROM files WHERE request_id = ?`, created.requestId),
  );
  assert.deepEqual(
    states.map((row) => row["state"]),
    ["aborted"],
  );
  await sendFile(api, opened, fileOf(randomBytes(10)), sending()); // the place is free again
});

// Seen failing on 2026-12-18 with the early check skipped: the file was uploaded, then its card failed.
test("a folder name the card refuses stops the file before anything is sent", async () => {
  const created = await createRequest(api, choices);
  const opened = await openRequest(api, created.requestId, created.linkKey);
  for (const path of ["..", "a/../b", "/a", "a\\b"])
    await assert.rejects(
      sendFile(api, opened, fileOf(randomBytes(10)), { ...sending(), path }),
      (error) => error instanceof ClientError && error.code === "bad-name",
      path,
    );
  const count = async () =>
    (
      await rows(
        db,
        sql(`SELECT id FROM files WHERE request_id = ?`, created.requestId),
      )
    ).length;
  assert.equal(await count(), 0);
  await sendFile(api, opened, fileOf(randomBytes(10)), {
    ...sending(),
    path: "Receipts/2025",
  }); // positive control
  assert.equal(await count(), 1);
  const [file] = (await listFiles(api, created.requestId, created.secret))
    .files;
  assert.equal(file?.card.path, "Receipts/2025");
});

const refused = (code: string) => (error: unknown) =>
  error instanceof ClientError && error.code === code;

test("with a password, the link alone cannot list, download or delete, and the password is never sent (C10)", async () => {
  const password = "Marker-password-7Kq2";
  const seen: string[] = [];
  const recorded: Api = {
    base: api.base,
    fetch: async (input, init) => {
      seen.push(urlOf(input), JSON.stringify(init?.headers ?? {}));
      if (typeof init?.body === "string") seen.push(init.body);
      return api.fetch(input, init);
    },
  };
  const created = await createRequest(recorded, { ...choices, password });
  assert.equal(created.password, true);
  assert.deepEqual(created.root, await passwordRoot(created.secret, password));
  const opened = await openRequest(
    recorded,
    created.requestId,
    created.linkKey,
  );
  await sendFile(recorded, opened, fileOf(randomBytes(100)), sending());

  // The link alone, or with another password, is refused.
  const wrong = await passwordRoot(created.secret, `${password}!`);
  for (const root of [created.secret, wrong])
    await assert.rejects(
      listFiles(recorded, created.requestId, root),
      refused("forbidden"),
    );
  // The link and the password list and download (positive control).
  const received = await listFiles(recorded, created.requestId, created.root);
  const [file] = received.files;
  assert.ok(file);
  assert.equal(file.card.size, 100);
  await assert.rejects(
    downloadFile(recorded, file, created.secret),
    refused("forbidden"),
  );
  await readAll(await downloadFile(recorded, file, created.root));
  await assert.rejects(
    deleteRequest(recorded, created.requestId, created.secret),
    refused("forbidden"),
  );

  // Nothing sent held the password, the link's secret or the root; the owner token was sent (positive
  // control: the recording saw the calls).
  const { ownerToken } = requesterKeys(created.root);
  const sent = seen.join("\n");
  assert.ok(sent.includes(toBase64url(ownerToken)));
  for (const value of [
    password,
    encodeURIComponent(password),
    toBase64url(created.secret),
    toBase64url(created.root),
  ])
    assert.ok(!sent.includes(value), value);
});

test("a password shorter than 12 characters is refused before anything is sent", async () => {
  const calls: string[] = [];
  const counted: Api = {
    base: api.base,
    fetch: (input, init) => {
      calls.push(urlOf(input));
      return api.fetch(input, init);
    },
  };
  await assert.rejects(
    createRequest(counted, { ...choices, password: "elevenchars" }),
    refused("password-too-short"),
  );
  assert.deepEqual(calls, []);
  await createRequest(counted, { ...choices, password: "twelve chars" });
  assert.equal(calls.length, 1); // positive control: the recording records
});

test("a share's files come back with its link alone, which can delete nothing, and nothing sent holds its secrets (C13)", async () => {
  const password = "Marker-password-7Kq2";
  const seen: string[] = [];
  const recorded: Api = {
    base: api.base,
    fetch: async (input, init) => {
      seen.push(urlOf(input), JSON.stringify(init?.headers ?? {}));
      if (typeof init?.body === "string") seen.push(init.body);
      return api.fetch(input, init);
    },
  };
  const terms = {
    name: "Lease papers",
    message: "The signed copies are inside.",
    expiresIn: 24 * 60 * 60,
    downloadsPerFile: 0,
  };
  for (const chosen of [{}, { password }]) {
    const share = await createShare(recorded, { ...terms, ...chosen });
    const id = share.to.requestId;
    const contents = [randomBytes(1000), randomBytes(0)];
    const options = { ...sending(), manageToken: share.manageToken };
    for (const [index, bytes] of contents.entries())
      await sendFile(
        recorded,
        share.to,
        fileOf(bytes, `file-${String(index)}.bin`),
        options,
      );
    // Without the manage token, a file is refused.
    await assert.rejects(
      sendFile(recorded, share.to, fileOf(randomBytes(1)), sending()),
      refused("forbidden"),
    );
    const ends = await finishShare(recorded, id, share.manageToken);
    assert.ok(Math.abs(ends - Date.now() - terms.expiresIn * 1000) < 60_000);

    // The receiver, from the link: what it holds, and the password if there is one.
    const link = shareLink(
      "https://a.example",
      id,
      share.secret,
      share.password,
    );
    const read = readPrivateFragment(link.slice(link.indexOf("#") + 1));
    assert.ok(link.startsWith(`https://a.example/s/${id}#`));
    assert.equal(read.password, "password" in chosen);
    const root = read.password
      ? await passwordRoot(read.secret, password)
      : read.secret;
    if (read.password)
      await assert.rejects(
        listFiles(recorded, id, read.secret),
        refused("forbidden"),
      );
    const received = await listFiles(recorded, id, root);
    assert.deepEqual(
      [received.share, received.closed, received.expiresAt, received.failed],
      [true, true, ends, 0],
    );
    assert.equal(received.files.length, 2);
    for (const [index, file] of received.files.entries())
      assert.deepEqual(
        await readAll(await downloadFile(recorded, file, root)),
        contents[index],
      );
    const opened = await openRequest(recorded, id, requesterKeys(root).linkKey);
    assert.deepEqual(
      [opened.share, opened.open, opened.note],
      [true, false, { name: terms.name, message: terms.message }],
    );
    const onlyTokens = () => {
      const sent = seen.join("\n");
      for (const token of [requesterKeys(root).ownerToken, share.manageToken])
        assert.ok(sent.includes(toBase64url(token)), "positive control");
      for (const value of [
        password,
        toBase64url(share.secret),
        toBase64url(share.root),
        requesterKeys(root).identity,
      ])
        assert.ok(!sent.includes(value), value);
    };
    onlyTokens();
    // Nothing the link holds or gives works as the manage token.
    const keys = requesterKeys(root);
    const { noteKey, uploadKey } = senderKeys(keys.linkKey);
    for (const value of [
      read.secret,
      root,
      keys.ownerToken,
      keys.linkKey,
      noteKey,
      uploadKey,
    ])
      await assert.rejects(
        deleteShare(recorded, id, value),
        refused("forbidden"),
      );
    await assert.rejects(
      deleteRequest(recorded, id, root),
      refused("forbidden"),
    );
    seen.length = 0; // the values just tried were sent on purpose

    // The sharer's browser deletes one file, then everything.
    const [first] = received.files;
    assert.ok(first);
    await removeShared(recorded, id, share.manageToken, [first.fileId]);
    assert.equal((await listFiles(recorded, id, root)).files.length, 1);
    await deleteShare(recorded, id, share.manageToken);
    await assert.rejects(listFiles(recorded, id, root), refused("not-found"));

    onlyTokens();
  }
});

test("the private link marks a password, and is read back", () => {
  const secret = newSecret();
  const plain = privateLink("https://a.example", "id", secret, false);
  const marked = privateLink("https://a.example", "id", secret, true);
  assert.equal(marked, plain.replace("#", "#p."));
  for (const [link, password] of [
    [plain, false],
    [marked, true],
  ] as const) {
    const read = readPrivateFragment(link.slice(link.indexOf("#") + 1));
    assert.deepEqual(read, { secret, password });
  }
  const fragment = toBase64url(secret);
  for (const bad of [
    `q.${fragment}`,
    `p.${fragment.slice(1)}`,
    `p.p.${fragment}`,
    "p.",
  ])
    assert.throws(() => readPrivateFragment(bad), bad);
});

test("the bot check's token goes in the body of the create call, the first file's and the report, and nowhere else", async () => {
  const human = (token: string) => Promise.resolve(token === "the-token");
  const checked = createServer(nodeHandler({ ...deps(), human }));
  await new Promise<void>((resolve) => checked.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${String((checked.address() as AddressInfo).port)}`;
    const bodies: string[] = [];
    const urls: string[] = [];
    const recorded: Api = {
      base,
      fetch: (input, init) => {
        urls.push(urlOf(input));
        if (typeof init?.body === "string") bodies.push(init.body);
        return fetch(input, init);
      },
    };
    await assert.rejects(
      createRequest(recorded, choices),
      refused("human-check-failed"),
    );
    const created = await createRequest(recorded, choices, "the-token");
    const opened = await openRequest(
      recorded,
      created.requestId,
      created.linkKey,
    );
    const deliveryId = newDeliveryId();
    await assert.rejects(
      sendFile(recorded, opened, fileOf(randomBytes(10)), {
        deliveryId,
        path: "",
      }),
      refused("human-check-failed"),
    );
    bodies.length = 0;
    await sendFile(recorded, opened, fileOf(randomBytes(10)), {
      deliveryId,
      path: "",
      check: "the-token",
    });
    await sendFile(recorded, opened, fileOf(randomBytes(10)), {
      deliveryId,
      path: "",
    });
    const fileCalls = bodies.filter((body) => body.includes('"deliveryId"'));
    assert.equal(fileCalls.length, 2);
    assert.deepEqual(
      fileCalls.map((body) => (JSON.parse(body) as { check?: string }).check),
      ["the-token", undefined],
    );
    const report = {
      reason: "phishing",
      details: "It asks for my bank password.",
      email: "",
      name: "",
      message: "",
    } as const;
    await assert.rejects(
      reportRequest(recorded, created.requestId, report),
      refused("human-check-failed"),
    );
    await reportRequest(recorded, created.requestId, report, "the-token");
    assert.ok(urls.length > 5, "positive control: the calls were recorded");
    assert.ok(urls.every((url) => !url.includes("the-token")));
  } finally {
    checked.close();
  }
});
