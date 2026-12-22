// THREAT-MODEL.md claims C3, C5 and C8, and usage totals against a scripted run (PHASES.md, Phase 2).
// The API is called directly, as a client that skips the app's pages would.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  bodySize,
  fromBase64url,
  ownerTokenHash,
  toBase64url,
} from "@almondtransfer-lite/crypto";
import { handle } from "../src/api.ts";
import { rows, sql } from "../src/sql.ts";
import { usageTotals } from "../src/usage.ts";
import {
  createRequest,
  encryptFile,
  newRequester,
  newServer,
  putParts,
  delivery,
  randomBytes,
  sendFile,
} from "./helpers.ts";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

describe("C3: the request link cannot list, download, close, remove or delete", () => {
  // Seen failing on 2026-12-17 with the token check removed (every guess got 200), and with GET
  // returning the owner token hash (the key list differed); on 2026-12-18 with remove's token check
  // removed; on 2026-12-22 with email's.
  test("every value the request link reveals is refused; the private link's token works", async () => {
    const server = newServer(
      undefined,
      {},
      { mail: { origin: "https://a.example", send: () => Promise.resolve() } },
    );
    const requester = await newRequester();
    const id = await createRequest(server, requester);
    const { fileId, uploadToken } = await sendFile(
      server,
      id,
      requester,
      randomBytes(1000),
    );

    // The request link holds requestId and linkKey; from them a sender gets noteKey, uploadKey, what
    // GET returns, and its own file's id and upload token.
    const revealed = await server.call("GET", `/api/requests/${id}`);
    assert.deepEqual(Object.keys(revealed.body).sort(), [
      "bytesLeft",
      "expiresAt",
      "filesLeft",
      "format",
      "limits",
      "open",
      "recipient",
      "sealedNote",
      "share",
    ]);
    const hash = toBase64url(ownerTokenHash(requester.ownerToken));
    assert.ok(JSON.stringify(revealed.body).includes(requester.recipient)); // positive control
    assert.ok(!JSON.stringify(revealed.body).includes(hash));

    const guesses = {
      linkKey: toBase64url(requester.linkKey),
      noteKey: toBase64url(requester.sender.noteKey),
      uploadKey: toBase64url(requester.sender.uploadKey),
      uploadToken,
      ownerTokenHash: hash, // not revealed, but the closest thing to the token the server holds
      zeros: toBase64url(new Uint8Array(32)),
    };
    const malformed = [
      "",
      id,
      requester.recipient,
      revealed.body.sealedNote as string,
      toBase64url(requester.ownerToken.subarray(0, 31)),
    ];
    const calls: [string, Record<string, unknown>][] = [
      [`/api/requests/${id}/list`, {}],
      [`/api/files/${fileId}/download`, {}],
      [`/api/requests/${id}/email`, { email: "ada@example.com" }],
      [`/api/requests/${id}/close`, {}],
      [`/api/requests/${id}/remove`, { fileIds: [fileId] }],
      [`/api/requests/${id}/delete`, {}],
    ];
    for (const [path, rest] of calls) {
      for (const [name, ownerToken] of Object.entries(guesses)) {
        const reply = await server.call("POST", path, { ownerToken, ...rest });
        assert.equal(reply.status, 403, `${path} with ${name}`);
      }
      for (const ownerToken of malformed) {
        const reply = await server.call("POST", path, { ownerToken, ...rest });
        assert.equal(
          reply.status,
          400,
          `${path} with ${ownerToken.slice(0, 12)}`,
        );
      }
      assert.equal((await server.call("POST", path, {})).status, 400);
    }

    // Nothing changed, and the private link's token works for each call (positive control).
    const after = await server.call("GET", `/api/requests/${id}`);
    assert.equal(after.body.open, true);
    const owner = { ownerToken: requester.ownerToken64 };
    for (const [path, rest] of calls) {
      const reply = await server.call("POST", path, { ...owner, ...rest });
      assert.equal(reply.status, 200, `${path} with the owner token`);
    }
    assert.deepEqual(server.errors, []);
  });
});

describe("C5: limits hold on the server", () => {
  // Seen failing on 2026-12-17 with any number accepted as a choice (expiresIn = 0 got 201).
  // Seen failing on 2026-12-18 with the plan's old file choices, up to 250 (maxFiles = 100 got 201).
  test("choices outside PRODUCT.md's lists are refused; every listed choice is accepted", async () => {
    const server = newServer();
    const requester = await newRequester();
    const refused: Record<string, unknown[]> = {
      expiresIn: [
        0,
        -600,
        599,
        601,
        3 * 86400 + 1,
        7 * 86400,
        "600",
        600.5,
        null,
      ],
      maxBytes: [
        0,
        10 * MiB - 1,
        10 * MiB + 1,
        10_000_000,
        5 * GiB + 1,
        6 * GiB,
      ],
      maxFiles: [0, 2, 5, 26, 49, 51, 100, 250, "50"],
      downloadsPerFile: [0, 4, 6, 10, true],
    };
    for (const [field, values] of Object.entries(refused)) {
      for (const value of values) {
        const reply = await server.call(
          "POST",
          "/api/requests",
          requester.createBody({ [field]: value }),
        );
        assert.equal(reply.status, 400, `${field} = ${String(value)}`);
      }
    }
    const { plan } = server.deps;
    const accepted: Record<string, readonly number[]> = {
      expiresIn: plan.expiresIn,
      maxBytes: plan.maxBytes,
      maxFiles: plan.maxFiles,
      downloadsPerFile: plan.downloadsPerFile,
    };
    for (const [field, values] of Object.entries(accepted)) {
      for (const value of values) {
        const reply = await server.call(
          "POST",
          "/api/requests",
          requester.createBody({ [field]: value }),
        );
        assert.equal(reply.status, 201, `${field} = ${String(value)}`);
      }
    }
  });

  // Seen failing on 2026-12-17 with each of: no body size cap (400, not 413); any age1 recipient
  // accepted; the note's version byte unchecked; extra JSON fields accepted.
  test("malformed requests are refused", async () => {
    const server = newServer();
    const requester = await newRequester();
    const good = requester.createBody();
    const { recipient, ...missing } = good;
    const x25519 = "age1" + "q".repeat(58);
    const bad: Record<string, unknown>[] = [
      missing,
      { ...good, extra: 1 },
      { ...good, recipient: x25519 },
      { ...good, recipient: recipient.slice(0, -1) },
      { ...good, recipient: recipient.toUpperCase() },
      { ...good, ownerTokenHash: toBase64url(new Uint8Array(31)) },
      { ...good, sealedNote: toBase64url(new Uint8Array(100)) }, // version 0
      { ...good, sealedNote: toBase64url(new Uint8Array([1, 2, 3])) },
      { ...good, sealedNote: toBase64url(new Uint8Array(4097).fill(1)) },
    ];
    for (const body of bad) {
      const reply = await server.call("POST", "/api/requests", body);
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 80));
    }
    const text = (body: string, type = "application/json") =>
      handle(
        new Request("https://almondtransfer.test/api/requests", {
          method: "POST",
          headers: { "content-type": type },
          body,
        }),
        server.deps,
      );
    assert.equal((await text("{")).status, 400);
    assert.equal((await text(JSON.stringify(good), "text/plain")).status, 400);
    assert.equal((await text(" ".repeat(64 * 1024 + 1))).status, 413);
    assert.equal((await text(JSON.stringify(good))).status, 201); // positive control

    // A file needs a well-formed id for its sending. Seen failing on 2026-12-18 without that check.
    const id = await createRequest(server, requester);
    const start = (body: Record<string, unknown>) =>
      server.call("POST", `/api/requests/${id}/files`, body);
    for (const deliveryId of [undefined, "", "x", 1, delivery() + "A"])
      assert.equal(
        (await start({ size: 1, deliveryId })).status,
        400,
        String(deliveryId),
      );
    assert.equal((await start({ size: 1 })).status, 400);
    assert.equal(
      (await start({ size: 1, deliveryId: delivery() })).status,
      201,
    ); // positive control
  });

  // Seen failing on 2026-12-17 with the insert's own max_files condition loosened: both starts got 201.
  test("a request takes no more files than it allows, even two at once", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester, { maxFiles: 1 });
    const start = () =>
      server.call("POST", `/api/requests/${id}/files`, {
        size: 10,
        deliveryId: delivery(),
      });
    const replies = await Promise.all([start(), start()]);
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
    const third = await start();
    assert.equal(third.status, 409);
    assert.equal(third.body.error, "too-many-files");
  });

  // Seen failing on 2026-12-17 with the check before the insert removed (wrong refusal), and with the
  // insert's own max_bytes condition loosened (both 6 MiB starts got 201).
  test("a request takes no more bytes than it allows", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester, { maxBytes: 10 * MiB });
    const start = (size: number) =>
      server.call("POST", `/api/requests/${id}/files`, {
        size,
        deliveryId: delivery(),
      });
    const over = await start(10 * MiB + 1);
    assert.equal(over.status, 409);
    assert.equal(over.body.error, "too-large");
    assert.equal((await start(6 * MiB)).status, 201);
    assert.equal((await start(4 * MiB + 1)).status, 409);
    assert.equal((await start(4 * MiB)).status, 201); // exactly the limit
    assert.equal((await start(5 * GiB + 1)).status, 400); // over every choice

    // Two at once: the insert itself checks the room, not only the check before it.
    const other = await createRequest(server, requester, {
      maxBytes: 10 * MiB,
    });
    const both = await Promise.all(
      [6 * MiB, 6 * MiB].map((size) =>
        server.call("POST", `/api/requests/${other}/files`, {
          size,
          deliveryId: delivery(),
        }),
      ),
    );
    assert.deepEqual(both.map((reply) => reply.status).sort(), [201, 409]);
  });

  // Seen failing on 2026-12-17 with the size check removed: completion got 200.
  test("a stored file must be exactly the size it declared", async () => {
    // A bucket that ignored the signed part length would let this through; the server checks the whole.
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester);
    const declared = 1000;
    const { body, card } = await encryptFile(
      requester,
      randomBytes(declared + 100),
    );
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: declared,
      deliveryId: delivery(),
    });
    const { fileId, uploadToken } = started.body as {
      fileId: string;
      uploadToken: string;
    };
    const [file] = await rows(
      server.db,
      sql(`SELECT upload_id FROM files WHERE id = ?`, fileId),
    );
    const key = `files/${id}/${fileId}`;
    const url = await server.storage.partUrl(
      key,
      String(file?.["upload_id"]),
      1,
      body.length,
      60,
    );
    const etags = await putParts([url], body, body.length);
    const reply = await server.call("POST", `/api/files/${fileId}/complete`, {
      uploadToken,
      etags,
      card: toBase64url(card),
    });
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error, "size-mismatch");
    assert.equal(await server.storage.size(key), undefined);
    assert.notEqual(body.length, bodySize(declared)); // the setup really did differ
  });

  // Seen failing on 2026-12-17 with the part range unchecked (parts 3-4 of 3 got 200), and with the token
  // check removed (a stranger's token got 200).
  test("part URLs: only the file's own parts, a few at a time, with its upload token", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester);
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 40 * MiB,
      deliveryId: delivery(),
    });
    const { fileId, uploadToken, partCount } = started.body as {
      fileId: string;
      uploadToken: string;
      partCount: number;
    };
    assert.equal(partCount, 3);
    const parts = (body: Record<string, unknown>) =>
      server.call("POST", `/api/files/${fileId}/parts`, {
        uploadToken,
        ...body,
      });
    for (const [first, count] of [
      [0, 1],
      [4, 1],
      [3, 2],
      [1, 0],
      [1, 21],
      [1.5, 1],
    ]) {
      const reply = await parts({ first, count });
      assert.equal(
        reply.status,
        400,
        `first ${String(first)}, count ${String(count)}`,
      );
    }
    const stranger = toBase64url(new Uint8Array(32).fill(7));
    const wrongToken = await server.call("POST", `/api/files/${fileId}/parts`, {
      uploadToken: stranger,
      first: 1,
      count: 1,
    });
    assert.equal(wrongToken.status, 403);
    const reply = await parts({ first: 1, count: 3 });
    assert.equal(reply.status, 200); // positive control
    assert.equal(reply.body.urls?.length, 3);
  });

  // Seen failing on 2026-12-17 with the ETag count unchecked (no ETags got 409, not 400), and with the
  // card's size unchecked (a 4,097-byte card got 200).
  test("completion needs every part's ETag and a card of the right form", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester);
    const { body, card } = await encryptFile(requester, randomBytes(500));
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 500,
      deliveryId: delivery(),
    });
    const { fileId, uploadToken } = started.body as {
      fileId: string;
      uploadToken: string;
    };
    const urls = await server.call("POST", `/api/files/${fileId}/parts`, {
      uploadToken,
      first: 1,
      count: 1,
    });
    const etags = await putParts(urls.body.urls as string[], body, body.length);
    const complete = (fields: Record<string, unknown>) =>
      server.call("POST", `/api/files/${fileId}/complete`, {
        uploadToken,
        etags,
        card: toBase64url(card),
        ...fields,
      });
    const bigCard = new Uint8Array(4097);
    bigCard.set(card);
    for (const fields of [
      { etags: [] },
      { etags: [...etags, ...etags] },
      { etags: ["<x>"] },
      { etags: "x" },
      { card: toBase64url(bigCard) },
      { card: toBase64url(new Uint8Array(100)) },
      { card: "" },
    ]) {
      const reply = await complete(fields);
      assert.equal(reply.status, 400, JSON.stringify(fields).slice(0, 60));
    }
    assert.equal((await complete({})).status, 200); // positive control
    assert.equal((await complete({})).status, 409); // only once
  });

  // Seen failing on 2026-12-17 with the expiry check removed: GET still answered 200.
  test("after expiry nothing is accepted or issued, but delete still works", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester, { expiresIn: 600 });
    const { fileId } = await sendFile(server, id, requester, randomBytes(100));
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 100,
      deliveryId: delivery(),
    });
    const { fileId: pending, uploadToken } = started.body as {
      fileId: string;
      uploadToken: string;
    };
    const owner = { ownerToken: requester.ownerToken64 };
    const calls: [string, string, unknown][] = [
      ["GET", `/api/requests/${id}`, undefined],
      [
        "POST",
        `/api/requests/${id}/files`,
        { size: 1, deliveryId: delivery() },
      ],
      [
        "POST",
        `/api/files/${pending}/parts`,
        { uploadToken, first: 1, count: 1 },
      ],
      ["POST", `/api/requests/${id}/list`, owner],
      ["POST", `/api/files/${fileId}/download`, owner],
    ];
    for (const [method, path, body] of calls) {
      const reply = await server.call(method, path, body);
      assert.ok([200, 201].includes(reply.status), `before expiry: ${path}`); // positive control
    }
    server.advance(600 * 1000);
    for (const [method, path, body] of calls) {
      const reply = await server.call(method, path, body);
      assert.equal(reply.status, 410, `after expiry: ${path}`);
    }
    const complete = await server.call(
      "POST",
      `/api/files/${pending}/complete`,
      {
        uploadToken,
        etags: ['"x"'],
        card: toBase64url(new TextEncoder().encode("age-encryption.org/v1\n")),
      },
    );
    assert.equal(complete.status, 410);
    assert.equal(
      (await server.call("POST", `/api/requests/${id}/close`, owner)).status,
      410,
    );
    assert.equal(
      (await server.call("POST", `/api/requests/${id}/delete`, owner)).status,
      200,
    );
  });

  // Seen failing on 2026-12-17 with the three closed checks on new files removed: the start got 201.
  test("a closed request takes no new files", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester);
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 100,
      deliveryId: delivery(),
    });
    assert.equal(started.status, 201); // positive control
    const owner = { ownerToken: requester.ownerToken64 };
    assert.equal(
      (await server.call("POST", `/api/requests/${id}/close`, owner)).status,
      200,
    );
    assert.equal(
      (await server.call("GET", `/api/requests/${id}`)).body.open,
      false,
    );
    const again = await server.call("POST", `/api/requests/${id}/files`, {
      size: 100,
      deliveryId: delivery(),
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "closed");
    const parts = await server.call(
      "POST",
      `/api/files/${started.body.fileId as string}/parts`,
      { uploadToken: started.body.uploadToken, first: 1, count: 1 },
    );
    assert.equal(parts.status, 409);
  });

  // Seen failing on 2026-12-17 with downloads_left unchecked (the second download got 200), and with the
  // usage record not tied to its action (the refused download was counted).
  test("each file is issued only as many downloads as chosen, and a refusal counts nothing", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester, { downloadsPerFile: 1 });
    const { fileId } = await sendFile(server, id, requester, randomBytes(100));
    const owner = { ownerToken: requester.ownerToken64 };
    const first = await server.call(
      "POST",
      `/api/files/${fileId}/download`,
      owner,
    );
    assert.equal(first.status, 200); // positive control
    assert.equal(first.body.downloadsLeft, 0);
    const second = await server.call(
      "POST",
      `/api/files/${fileId}/download`,
      owner,
    );
    assert.equal(second.status, 409);
    assert.equal(second.body.error, "no-downloads-left");
    const totals = await usageTotals(server.db, 0, Number.MAX_SAFE_INTEGER);
    assert.equal(totals.download_issued.count, 1);
  });

  // Seen failing on 2026-12-17 with the lifetime not capped at the request's expiry.
  test("signed URLs never outlive the request", async () => {
    const server = newServer();
    const requester = await newRequester();
    const id = await createRequest(server, requester, { expiresIn: 600 });
    const { fileId } = await sendFile(server, id, requester, randomBytes(100));
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 100,
      deliveryId: delivery(),
    });
    const owner = { ownerToken: requester.ownerToken64 };
    const lifetimes = async () => {
      const download = await server.call(
        "POST",
        `/api/files/${fileId}/download`,
        owner,
      );
      const parts = await server.call(
        "POST",
        `/api/files/${started.body.fileId as string}/parts`,
        { uploadToken: started.body.uploadToken, first: 1, count: 1 },
      );
      const expires = (url: string) =>
        new URL(url).searchParams.get("X-Amz-Expires");
      return [
        expires(download.body.url as string),
        expires(parts.body.urls?.[0] ?? ""),
      ];
    };
    assert.deepEqual(await lifetimes(), ["300", "600"]); // the plan's, then capped at 600 s left
    server.advance(590 * 1000);
    assert.deepEqual(await lifetimes(), ["10", "10"]);
  });
});

describe("C8: usage records hold no IP address, token, key or name", () => {
  // Seen failing on 2026-12-17 with the owner token hash written as a usage record's id.
  test("every flow, with markers everywhere, leaves none in the usage table", async () => {
    const headers = {
      "user-agent": "MARKER-USER-AGENT",
      "x-forwarded-for": "203.0.113.77",
      "cf-connecting-ip": "198.51.100.23",
      "x-real-ip": "192.0.2.41",
    };
    const server = newServer(undefined, headers);
    const requester = await newRequester({
      name: "MARKER-NOTE-NAME",
      message: "MARKER-NOTE-MESSAGE",
    });
    const id = await createRequest(server, requester);
    await server.call("GET", `/api/requests/${id}`);
    const sent = await sendFile(
      server,
      id,
      requester,
      randomBytes(70000),
      "MARKER-FILE-NAME.pdf",
    );
    const started = await server.call("POST", `/api/requests/${id}/files`, {
      size: 10,
      deliveryId: delivery(),
    });
    await server.call(
      "POST",
      `/api/files/${started.body.fileId as string}/abort`,
      {
        uploadToken: started.body.uploadToken,
      },
    );
    const owner = { ownerToken: requester.ownerToken64 };
    await server.call("POST", `/api/requests/${id}/list`, owner);
    await server.call("POST", `/api/files/${sent.fileId}/download`, owner);
    await server.call("POST", `/api/requests/${id}/close`, owner);
    await server.call("POST", `/api/requests/${id}/delete`, owner);
    assert.deepEqual(server.errors, []);

    const secrets: Record<string, Uint8Array | string> = {
      secret: requester.secret,
      identity: requester.identity,
      ownerToken: requester.ownerToken,
      ownerTokenHash: ownerTokenHash(requester.ownerToken),
      linkKey: requester.linkKey,
      noteKey: requester.sender.noteKey,
      uploadKey: requester.sender.uploadKey,
      uploadToken: fromBase64url(sent.uploadToken),
      recipient: requester.recipient,
      ...headers,
      noteName: "MARKER-NOTE-NAME",
      fileName: "MARKER-FILE-NAME",
    };
    const forms = (value: Uint8Array | string): string[] =>
      typeof value === "string"
        ? [value]
        : [toBase64url(value), Buffer.from(value).toString("hex")];

    const usage = await rows(server.db, sql(`SELECT * FROM usage`));
    const cells = usage.flatMap((row) =>
      Object.values(row).map((cell) =>
        cell instanceof Uint8Array
          ? Buffer.from(cell).toString("hex")
          : String(cell),
      ),
    );
    // Positive control: the table holds what the run did.
    assert.equal(usage.length, 6);
    assert.ok(cells.includes(String(bodySize(70000))));
    for (const [name, value] of Object.entries(secrets)) {
      for (const form of forms(value)) {
        const found = cells.filter((cell) => cell.includes(form));
        assert.deepEqual(found, [], `${name} is in the usage table`);
      }
    }
  });
});

describe("usage totals", () => {
  test("match a scripted run", async () => {
    const server = newServer();
    const from = server.deps.now();
    const owner = (requester: { ownerToken64: string }) => ({
      ownerToken: requester.ownerToken64,
    });

    const a = await newRequester();
    const idA = await createRequest(server, a);
    const sizesA = [0, 1000, 16 * MiB + 5];
    for (const size of sizesA)
      await sendFile(server, idA, a, randomBytes(size));

    const b = await newRequester();
    const idB = await createRequest(server, b);
    const { fileId } = await sendFile(server, idB, b, randomBytes(70000));
    for (let i = 0; i < 2; i++)
      await server.call("POST", `/api/files/${fileId}/download`, owner(b));

    const c = await newRequester();
    const idC = await createRequest(server, c);
    const started = await server.call("POST", `/api/requests/${idC}/files`, {
      size: 5 * MiB,
      deliveryId: delivery(),
    });
    await server.call(
      "POST",
      `/api/files/${started.body.fileId as string}/abort`,
      {
        uploadToken: started.body.uploadToken,
      },
    );

    await server.call("POST", `/api/requests/${idA}/delete`, owner(a));
    // Refusals record nothing.
    await server.call("POST", `/api/requests/${idA}/files`, {
      size: 1,
      deliveryId: delivery(),
    });
    await server.call("POST", `/api/files/${fileId}/download`, {
      ownerToken: a.ownerToken64,
    });

    const sum = (sizes: number[]) =>
      sizes.reduce((total, size) => total + bodySize(size), 0);
    assert.deepEqual(
      await usageTotals(server.db, from, server.deps.now() + 1),
      {
        request_created: { count: 3, bytes: 0 },
        upload_started: { count: 5, bytes: sum([...sizesA, 70000, 5 * MiB]) },
        upload_completed: { count: 4, bytes: sum([...sizesA, 70000]) },
        download_issued: { count: 2, bytes: 2 * bodySize(70000) },
        bytes_deleted: { count: 1, bytes: sum(sizesA) },
      },
    );
    assert.deepEqual(server.errors, []);
  });
});
