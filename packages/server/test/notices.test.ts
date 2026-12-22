// Emails to a request's owner when files arrive (notices.ts, mail.ts; DECISIONS D75), on node:sqlite and
// on D1: only to an address whose owner opened the link in a first email, one for the files that arrive
// together, with no secret in any of them, within the day's limits; and the address goes with its link.
//
// Seen failing on 2026-12-22, each against its own break:
// - "told once": a word about an inbox, or the site's name, in the first email; telling before the address is
//   confirmed; taking any token; a new address counted as
//   confirmed.
// - "arrive together": no quiet time; uploads not waited for, or waited for without end; two runs at once
//   both sending.
// - "no email holds": a stranger's word in an email; the two forms of an email with different links.
// - "stops them": taking any token; the address kept after stopping.
// - "the address goes": kept for a closed link, or a deleted one; deleted before the last files are told of.
// - "only a request's owner": no owner token needed; a share taking an address; any text, or any length,
//   taken as one.
// - "sends no email": emails offered without a way to send them, or for a share.
// - "limited": no limit by visitor, or by address; capitals, dots or a "+" making another address; first
//   emails using all of the day's; the day's count never purged.
// - "nobody answered": confirming gives nothing back; each press of the button, or stopping, gives one back.
// - "past the day's limit": no limit; what waits for the next day lost.
// - "could not be sent": the address kept when the first email failed; tried again every minute; never
//   dropped; failures counted across successes.
// - "locked": the address deleted at once; its owner told of files; its emails stopped; the address left out
//   of the notice, or of the copy.
// - "the email service": a refusal taken for sent; a redirect followed; an address in the error; any text
//   taken as the app's address.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toBase64url } from "@almondtransfer-lite/crypto";
import { exportRequest } from "../src/export.ts";
import { appOrigin, httpMail, isEmail, type Message } from "../src/mail.ts";
import { defaultPlan, type Plan } from "../src/plan.ts";
import { rows, sql } from "../src/sql.ts";
import { sweep } from "../src/sweep.ts";
import {
  createRequest,
  createShare,
  delivery,
  encryptFile,
  newRequester,
  newServer,
  newSharer,
  randomBytes,
  sendFile,
  type Requester,
} from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ORIGIN = "https://lite.example";
const ADA = "ada@example.com";

/** A server that can send email; `broken` makes the sending fail. */
function mailing(change: Partial<Plan> = {}) {
  const sent: Message[] = [];
  const alerts: string[] = [];
  const alertTexts: string[] = [];
  const state = { broken: false };
  const server = newServer(
    { ...defaultPlan, ...change },
    {},
    {
      mail: {
        origin: ORIGIN,
        send: (message) => {
          if (state.broken) return Promise.reject(new Error("mail: E_TEST"));
          sent.push(message);
          return Promise.resolve();
        },
      },
      alert: (subject, text) => {
        alerts.push(subject);
        alertTexts.push(text);
        return Promise.resolve();
      },
    },
  );
  // The sweep retries what failed at every tenth minute: start just after one.
  server.advance(10 * MINUTE - (server.deps.now() % (10 * MINUTE)) + 1);
  return { server, sent, alerts, alertTexts, state };
}
type Mailing = ReturnType<typeof mailing>;

const signUp = (
  { server }: Mailing,
  id: string,
  requester: Requester,
  email: unknown = ADA,
) =>
  server.call("POST", `/api/requests/${id}/email`, {
    ownerToken: requester.ownerToken64,
    email,
  });

/** The token in the newest email's link to its own page. */
function tokenIn(message: Message | undefined): string {
  const found =
    /https:\/\/lite\.example\/e\/[\w-]{22}#(?:stop\.)?([\w-]{43})\n/.exec(
      message?.text ?? "",
    );
  assert.ok(found?.[1], message?.text);
  return found[1];
}

const answer = ({ server }: Mailing, id: string, token: string, on: unknown) =>
  server.call("POST", `/api/requests/${id}/email/answer`, { token, on });

/** A request whose owner asked for emails and confirmed the address. */
async function confirmed(mailing: Mailing, choices = {}) {
  const requester = await newRequester();
  const id = await createRequest(mailing.server, requester, choices);
  assert.equal((await signUp(mailing, id, requester)).status, 200);
  const token = tokenIn(mailing.sent.at(-1));
  assert.equal((await answer(mailing, id, token, true)).status, 200);
  mailing.sent.length = 0;
  return { id, requester, token };
}

const addresses = async ({ server }: Mailing) =>
  (await rows(server.db, sql(`SELECT email FROM notices`))).map((row) =>
    String(row["email"]),
  );

test("an owner is told once the link in the first email was opened, and not before", async () => {
  const mail = mailing();
  const { server, sent } = mail;
  const requester = await newRequester();
  const created = await server.call(
    "POST",
    "/api/requests",
    requester.createBody(),
  );
  assert.equal(created.body.emails, true);
  const id = created.body.requestId as string;

  assert.deepEqual(await signUp(mail, id, requester), {
    status: 200,
    body: { confirmed: false },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, ADA);
  const token = tokenIn(sent[0]);
  // Whoever gets it by mistake learns nothing from it: no inbox, no files, no site but in the link (D79).
  assert.equal(sent[0].subject, "Confirm your email");
  assert.equal(
    sent[0].text,
    `Confirm your email\n\nConfirm my email:\n${ORIGIN}/e/${id}#${token}\n\nAlmond Transfer Lite\n`,
  );
  assert.equal(
    sent[0].html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    "Almond Transfer Lite Confirm your email Confirm my email",
  );

  await sendFile(server, id, requester, randomBytes(100));
  server.advance(5 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1, "nothing before the address is confirmed");

  for (const [wrong, status] of [
    [toBase64url(randomBytes(32)), 404],
    [token.slice(1), 400],
    [requester.ownerToken64, 404],
  ] as const)
    assert.equal((await answer(mail, id, wrong, true)).status, status);
  assert.equal((await answer(mail, id, token, "yes")).status, 400);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1);

  // The file that came before is told of too, once.
  assert.equal((await answer(mail, id, token, true)).status, 200);
  assert.equal((await answer(mail, id, token, true)).status, 200); // opened twice
  await sweep(server.deps, 50);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.to, ADA);
  assert.equal(sent[1].subject, "A file arrived in your inbox");
  assert.equal(tokenIn(sent[1]), token);
  assert.deepEqual(server.errors, []);
  // Each email's link does one thing.
  assert.match(sent[0].text, /\/e\/[\w-]{22}#[\w-]{43}\n/);
  assert.match(sent[1].text, /\/e\/[\w-]{22}#stop\.[\w-]{43}\n/);
  // Asked for again, a confirmed address is not written to; another one must be confirmed.
  assert.deepEqual((await signUp(mail, id, requester)).body, {
    confirmed: true,
  });
  assert.equal(sent.length, 2);
  assert.equal(
    (await signUp(mail, id, requester, "b@example.com")).body.confirmed,
    false,
  );
  await sendFile(server, id, requester, randomBytes(100));
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  assert.deepEqual(
    sent.map((message) => message.to),
    [ADA, ADA, "b@example.com"],
  );
});

test("files that arrive together are told of in one email, those that come later in another", async () => {
  const mail = mailing();
  const { server, sent } = mail;
  const { id, requester } = await confirmed(mail);
  const together = delivery();
  await sendFile(server, id, requester, randomBytes(100), "a.txt", together);
  await sendFile(server, id, requester, randomBytes(100), "b.txt", together);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 0, "more may be on its way");

  // A third is on its way: waited for, but not for ever.
  const { body } = await encryptFile(requester, randomBytes(100));
  const third = await server.call("POST", `/api/requests/${id}/files`, {
    size: 100,
    deliveryId: together,
  });
  assert.equal(third.status, 201);
  assert.ok(body.length > 0);
  server.advance(5 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 0, "one is still on its way");
  server.advance(26 * MINUTE);
  // Two runs at once, as a late one can meet the next, send one email.
  await Promise.all([sweep(server.deps, 50), sweep(server.deps, 50)]);
  assert.deepEqual(
    sent.map((message) => message.subject),
    ["2 files arrived in your inbox"],
  );

  await server.call("POST", `/api/files/${third.body.fileId ?? ""}/abort`, {
    uploadToken: third.body.uploadToken,
  });
  server.advance(5 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1, "nothing new");
  await sendFile(server, id, requester, randomBytes(100));
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  assert.deepEqual(
    sent.map((message) => message.subject),
    ["2 files arrived in your inbox", "A file arrived in your inbox"],
  );
  assert.deepEqual(server.errors, []);
});

test("no email holds a secret, a name or a stranger's words", async () => {
  const mail = mailing();
  const { server, sent } = mail;
  const requester = await newRequester({
    name: "Q4 receipts",
    message: "Please send your files.",
  });
  const id = await createRequest(server, requester);
  await signUp(mail, id, requester);
  await answer(mail, id, tokenIn(sent[0]), true);
  await sendFile(server, id, requester, randomBytes(10), "passport.pdf");
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 2);
  for (const message of sent) {
    const all = JSON.stringify(message);
    assert.ok(all.includes(id)); // positive control: it is about this request
    for (const secret of [
      requester.secret,
      requester.ownerToken,
      requester.linkKey,
      requester.sender.noteKey,
      requester.sender.uploadKey,
    ])
      assert.ok(!all.includes(toBase64url(secret)));
    assert.doesNotMatch(all, /Q4 receipts|Please send|passport/);
    // Both forms say the same and hold the same links.
    for (const link of message.text.match(/https:\S+/g) ?? [])
      assert.ok(message.html.includes(`href="${link}"`), link);
  }
  // The inbox's address, without the part that opens it.
  assert.match(
    sent[1]?.text ?? "",
    new RegExp(`Open your inbox:\n${ORIGIN}/o/${id}\n`),
  );
});

test("the link in each email stops them, and the address is deleted", async () => {
  const mail = mailing();
  const { server, sent } = mail;
  const { id, requester, token } = await confirmed(mail);
  const other = await confirmed(mail);
  assert.equal((await answer(mail, id, other.token, false)).status, 404);
  assert.deepEqual(await addresses(mail), [ADA, ADA]);
  assert.equal((await answer(mail, id, token, false)).status, 200);
  assert.deepEqual(await addresses(mail), [ADA]);
  await sendFile(server, id, requester, randomBytes(100));
  await sendFile(server, other.id, other.requester, randomBytes(100));
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  assert.deepEqual(
    sent.map((message) => message.text.includes(other.id)),
    [true],
  );
  assert.equal((await answer(mail, id, token, true)).status, 404);
});

test("the address goes when the link ends, is closed or is deleted, after the last files are told of", async () => {
  const mail = mailing();
  const { server, sent } = mail;
  const ends = await confirmed(mail, { expiresIn: 3600 });
  const closes = await confirmed(mail);
  const goes = await confirmed(mail);
  const stays = await confirmed(mail);
  await sweep(server.deps, 50);
  assert.equal((await addresses(mail)).length, 4);
  for (const [{ id, requester }, call] of [
    [closes, "close"],
    [goes, "delete"],
  ] as const)
    assert.equal(
      (
        await server.call("POST", `/api/requests/${id}/${call}`, {
          ownerToken: requester.ownerToken64,
        })
      ).status,
      200,
    );
  await sweep(server.deps, 50);
  assert.equal((await addresses(mail)).length, 2);

  server.advance(HOUR - 30_000);
  await sendFile(server, ends.id, ends.requester, randomBytes(100));
  server.advance(40_000);
  await sweep(server.deps, 50);
  assert.equal(
    (await addresses(mail)).length,
    2,
    "its last file is not told of",
  );
  server.advance(MINUTE);
  await sweep(server.deps, 50);
  assert.deepEqual(
    sent.map((message) => message.subject),
    ["A file arrived in your inbox"],
  );
  assert.equal((await addresses(mail)).length, 1);
  assert.equal((await answer(mail, stays.id, stays.token, true)).status, 200);
});

test("only a request's owner can ask, for an address that is one", async () => {
  const mail = mailing();
  const { server, sent } = mail;
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const stranger = await newRequester();
  assert.equal((await signUp(mail, id, stranger)).status, 403);
  for (const bad of [
    "",
    "ada",
    "ada@example",
    "ada@example.com,eve@example.com",
    "Ada <ada@example.com>",
    "ada@example.com\r\nBcc: eve@example.com",
    `${"a".repeat(65)}@example.com`,
    `ada@${"example.".repeat(40)}com`,
    7,
    null,
  ]) {
    const refused = await signUp(mail, id, requester, bad);
    assert.deepEqual(
      [refused.status, refused.body.error],
      [400, "bad-email"],
      String(bad),
    );
  }
  // A share's link gives its owner token to everyone who has it, and nothing arrives in it.
  const sharer = await newSharer();
  const share = await createShare(server, sharer);
  assert.equal((await signUp(mail, share, sharer)).status, 403);
  assert.equal(sent.length, 0);
  assert.equal((await signUp(mail, id, requester)).status, 200);
  assert.equal(sent.length, 1);

  for (const good of ["a.b+c@sub.example.co", "o'neil@example.ca"])
    assert.ok(isEmail(good), good);
});

test("an instance that sends no email offers none", async () => {
  const server = newServer();
  const requester = await newRequester();
  const created = await server.call(
    "POST",
    "/api/requests",
    requester.createBody(),
  );
  assert.equal(created.body.emails, false);
  const refused = await server.call(
    "POST",
    `/api/requests/${created.body.requestId ?? ""}/email`,
    { ownerToken: requester.ownerToken64, email: ADA },
  );
  assert.deepEqual([refused.status, refused.body.error], [403, "emails-off"]);
  const shared = await newSharer();
  const share = await mailing().server.call(
    "POST",
    "/api/shares",
    shared.shareBody(),
  );
  assert.equal(share.body.emails, false);
});

test("first emails are limited by visitor and by address, and to half of the day's", async () => {
  const mail = mailing({
    confirmsPerVisitorPerDay: 3,
    confirmsPerAddressPerDay: 2,
    emailsPerDay: 10,
  });
  const { server, sent } = mail;
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const from = async (visitor: string, email: string) => {
    server.from(visitor);
    const { status, body } = await signUp(mail, id, requester, email);
    return body.error ?? status;
  };
  assert.equal(await from("203.0.113.1", ADA), 200);
  assert.equal(await from("203.0.113.1", ADA.toUpperCase()), 200);
  assert.equal(await from("203.0.113.1", ADA), "too-many-emails");
  assert.equal(await from("203.0.113.2", ADA), "too-many-emails");
  for (const same of ["a.da@example.com", "Ada+x@example.com"])
    assert.equal(await from("203.0.113.5", same), "too-many-emails", same);
  assert.equal(await from("203.0.113.1", "b@example.com"), "too-many-emails");
  assert.equal(await from("203.0.113.2", "b@example.com"), 200);
  assert.equal(await from("203.0.113.3", "c@example.com"), 200);
  assert.equal(await from("203.0.113.3", "d@example.com"), 200);
  assert.equal(await from("203.0.113.4", "e@example.com"), "emails-busy");
  assert.equal(sent.length, 5);
  server.advance(24 * HOUR);
  assert.equal(await from("203.0.113.1", ADA), 200, "a new day");
  await sweep(server.deps, 50);
  // No address is kept for these counts, and yesterday's are gone.
  const counts = await rows(server.db, sql(`SELECT key FROM visitors`));
  assert.equal(counts.length, 2);
  assert.doesNotMatch(JSON.stringify(counts), /example|203\.0/i);
  assert.equal(
    (await rows(server.db, sql(`SELECT * FROM emails_daily`))).length,
    1,
  );
});

test("the limit by address is on first emails nobody answered", async () => {
  const mail = mailing({ confirmsPerAddressPerDay: 2 });
  const { server, sent } = mail;
  // Whoever confirms each time can ask for as many inboxes as they like.
  for (let i = 0; i < 4; i++) await confirmed(mail);
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const ask = async () => (await signUp(mail, id, requester)).status;
  assert.equal(await ask(), 200);
  const first = tokenIn(sent.at(-1));
  assert.equal(await ask(), 200);
  assert.equal(await ask(), 429);
  // Only the newest link confirms, and pressing its button again gives nothing back.
  assert.equal((await answer(mail, id, first, true)).status, 404);
  assert.equal(await ask(), 429);
  const last = tokenIn(sent.at(-1));
  for (let i = 0; i < 3; i++)
    assert.equal((await answer(mail, id, last, true)).status, 200);
  const other = await createRequest(server, requester);
  assert.equal((await signUp(mail, other, requester)).status, 200);
  assert.equal((await signUp(mail, other, requester)).status, 429);
  // Stopping them gives nothing back either.
  assert.equal(
    (await answer(mail, other, tokenIn(sent.at(-1)), false)).status,
    200,
  );
  assert.equal((await signUp(mail, other, requester)).status, 429);
});

test("past the day's limit an owner is told the next day, and the operator hears of it once", async () => {
  const mail = mailing({ emailsPerDay: 2 });
  const { server, sent, alerts } = mail;
  const first = await confirmed(mail);
  await sendFile(server, first.id, first.requester, randomBytes(100));
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1);
  await sendFile(server, first.id, first.requester, randomBytes(100));
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1);
  assert.deepEqual(alerts, [
    "Safety alert: emails to inbox owners today, 80% used",
    "Safety alert: emails to inbox owners today, at the limit",
  ]);
  server.advance(24 * HOUR);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 2);
});

test("an email that could not be sent is tried again, and after six times the address is dropped", async () => {
  const mail = mailing();
  const { server, sent, state } = mail;
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  state.broken = true;
  const failed = await signUp(mail, id, requester);
  assert.deepEqual([failed.status, failed.body.error], [503, "email-failed"]);
  assert.deepEqual(await addresses(mail), []);
  state.broken = false;

  const told = await confirmed(mail);
  await sendFile(server, told.id, told.requester, randomBytes(100));
  state.broken = true;
  server.errors.length = 0;
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  server.advance(MINUTE);
  await sweep(server.deps, 50);
  assert.equal(server.errors.length, 1, "not again within the ten minutes");
  assert.doesNotMatch(String(server.errors), /ada/);
  state.broken = false;
  server.advance(7 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 1);

  state.broken = true;
  await sendFile(server, told.id, told.requester, randomBytes(100));
  for (let run = 0; run < 6; run++) {
    assert.deepEqual(await addresses(mail), [ADA], String(run));
    server.advance(10 * MINUTE);
    await sweep(server.deps, 50);
  }
  assert.deepEqual(await addresses(mail), []);
});

test("a link locked for the police keeps the owner's address with it, and tells them nothing", async () => {
  const mail = mailing({ holdReported: true });
  const { server, sent, alertTexts } = mail;
  const { id, requester, token } = await confirmed(mail);
  await sendFile(server, id, requester, randomBytes(100));
  const reported = await server.call("POST", `/api/requests/${id}/report`, {
    reason: "child-abuse",
    details: "Something is wrong with this link.",
    email: "",
    name: "",
    message: "",
  });
  assert.equal(reported.status, 200);
  assert.match(
    alertTexts.join("\n"),
    /confirmed this address, to be told when files arrive: ada@example\.com\n/,
  );
  server.advance(2 * MINUTE);
  await sweep(server.deps, 50);
  assert.equal(sent.length, 0);
  assert.equal((await answer(mail, id, token, false)).status, 404);
  assert.deepEqual(await addresses(mail), [ADA]);
  const parent = mkdtempSync(join(tmpdir(), "almond-notices-"));
  try {
    const directory = join(parent, "copy");
    await exportRequest(server.db, server.storage, id, directory);
    const kept = readdirSync(directory).filter((name) =>
      name.endsWith(".json"),
    );
    assert.ok(
      kept.some((name) =>
        readFileSync(join(directory, name), "utf8").includes(ADA),
      ),
      String(kept),
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
  server.advance(defaultPlan.holdDays * 24 * HOUR);
  await sweep(server.deps, 50);
  assert.deepEqual(await addresses(mail), []);
});

test("the email service gets each message once, with the key, and a refusal names no address", async () => {
  const seen: { headers: unknown; body: unknown }[] = [];
  let status = 200;
  const service = createServer((message, reply) => {
    let text = "";
    message.on("data", (chunk: Buffer) => (text += chunk.toString()));
    message.on("end", () => {
      seen.push({
        headers: message.headers.authorization,
        body: JSON.parse(text),
      });
      reply.writeHead(status, { location: "/elsewhere" }).end("no ada for you");
    });
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  const { port } = service.address() as AddressInfo;
  try {
    const send = httpMail(
      `http://127.0.0.1:${String(port)}/emails`,
      "key",
      "notify@lite.example",
    );
    const message = { to: ADA, subject: "s", text: "t", html: "<p>t</p>" };
    await send(message);
    assert.deepEqual(seen, [
      {
        headers: "Bearer key",
        body: { from: "notify@lite.example", ...message },
      },
    ]);
    for (status of [422, 500, 302])
      await assert.rejects(send(message), (error: Error) => {
        assert.match(error.message, /^mail: /);
        assert.doesNotMatch(error.message, /ada/);
        return true;
      });
    assert.equal(seen.length, 4, "a redirect is not followed");
  } finally {
    service.close();
  }
  for (const bad of ["lite.example", "https://lite.example/", "ftp://a.b"])
    assert.throws(() => appOrigin(bad), bad);
  assert.equal(appOrigin(ORIGIN), ORIGIN);
});
