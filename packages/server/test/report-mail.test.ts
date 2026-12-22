// Each abuse report is emailed to the operator whole (report-mail.ts; DECISIONS D50), against a scripted
// client, on node:sqlite and on D1: what the email holds, the daily cap, and a report that cannot be
// sent is still kept.
//
// Seen failing on 2026-12-18:
// - "emailed whole": with the report not emailed; and with the start of what happened in the subject.
// - "at most": with no daily cap.
// - "cannot be emailed": with a failed send not caught (the report answered server-error).
// On 2026-12-22 (D73): "what becomes of the link", with nothing said of it, and with a link that still works
// said to be locked; "a notice for the police", with
// the reporter's words left out; and "do not use up", with all reports counted together.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPlan, planWith } from "../src/plan.ts";
import { rows, sql } from "../src/sql.ts";
import { keepStatement, takedownStatements } from "../src/takedown.ts";
import {
  createRequest,
  newRequester,
  newServer,
  randomBytes,
  sendFile,
} from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

/** A plan whose reports act on their links (held.test.ts). */
const ACTING = planWith('{"takedownAfterSeconds":5400,"holdReported":true}');

function mailed(
  reportEmailsPerDay = defaultPlan.reportEmailsPerDay,
  plan = defaultPlan,
) {
  const sent: { subject: string; text: string }[] = [];
  let fail = false;
  const server = newServer(
    { ...plan, reportEmailsPerDay },
    {},
    {
      alert: (subject, text) => {
        if (fail) return Promise.reject(new Error("not sent"));
        sent.push({ subject, text });
        return Promise.resolve();
      },
    },
  );
  return {
    server,
    sent,
    failSending: () => {
      fail = true;
    },
  };
}

const report = {
  reason: "phishing",
  details: "DETAILS-MARKER: it asks for my card at https://bad.example/",
  email: "reader@example.com",
  name: "NAME-MARKER Your bank",
  message: "MESSAGE-MARKER Upload a photo of your card.",
};

async function reported(server: ReturnType<typeof newServer>, body = report) {
  const id = await createRequest(server, await newRequester());
  const reply = await server.call("POST", `/api/requests/${id}/report`, body);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return id;
}

test("each report is emailed whole once stored, and its subject holds nothing a stranger wrote", async () => {
  const { server, sent } = mailed();
  const id = await reported(server);
  const [stored] = await rows(
    server.db,
    sql(`SELECT id FROM reports WHERE request_id = ?`, id),
  );
  assert.equal(sent.length, 1);
  const [email] = sent;
  assert.ok(email);
  assert.equal(
    email.subject,
    "Abuse report on almondtransfer.test: Phishing or a scam",
  );
  for (const part of [
    "Reason: Phishing or a scam",
    `Request: ${id}`,
    `Report: ${String(stored?.["id"])}`,
    "Reporter's email: reader@example.com",
    "written by strangers",
    report.details,
    report.name,
    report.message,
  ])
    assert.ok(email.text.includes(part), part);
  assert.doesNotMatch(email.subject, /MARKER|example\.com|bad\.example/);
});

test("the email says what becomes of the link", async () => {
  const plain = mailed();
  await reported(plain.server);
  assert.match(plain.sent[0]?.text ?? "", /The link still works\. To take it/);
  await reported(plain.server, { ...report, reason: "child-abuse" });
  const urgent = plain.sent[1]?.text ?? "";
  assert.match(urgent, /The link still works\.\nLock it first, with --hold/);
  assert.doesNotMatch(urgent, /The link is locked/);

  const { server, sent } = mailed(undefined, ACTING);
  const id = await reported(server);
  const due = new Date(server.deps.now() + 90 * 60 * 1000)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  assert.ok(sent[0]?.text.includes(`comes down by itself at ${due} UTC`));
  const again = () => server.call("POST", `/api/requests/${id}/report`, report);
  await server.db.batch([keepStatement(id, server.deps.now())]);
  await again();
  assert.match(sent[1]?.text ?? "", /You chose to keep this link/);
  await server.db.batch(takedownStatements(id, server.deps.now()));
  await again();
  assert.match(sent[2]?.text ?? "", /The link was already gone\./);
});

test("a report of child sexual abuse is urgent, and holds a notice for the police with what is known", async () => {
  const { server, sent } = mailed(undefined, ACTING);
  const requester = await newRequester();
  const id = await createRequest(server, requester);
  const a = await sendFile(server, id, requester, randomBytes(300));
  const b = await sendFile(server, id, requester, randomBytes(500));
  const download = await server.call(
    "POST",
    `/api/files/${a.fileId}/download`,
    { ownerToken: requester.ownerToken64 },
  );
  assert.equal(download.status, 200);
  const reply = await server.call("POST", `/api/requests/${id}/report`, {
    ...report,
    reason: "child-abuse",
  });
  assert.equal(reply.status, 200);
  const [email] = sent;
  assert.ok(email);
  assert.equal(
    email.subject,
    "URGENT: child abuse report on almondtransfer.test",
  );
  const time = new Date(server.deps.now())
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  const [before, notice, after] = email.text.split(/^-{10} .* -{10}$/m);
  assert.ok(before?.includes("The link is locked") && after !== undefined);
  // What the notice must hold (SOR/2011-292, s. 11), each from this report and this link.
  for (const part of [
    "1. The offence",
    "child sexual abuse and exploitation material",
    `2 encrypted files, ${String(a.body.length + b.body.length)} bytes in all, in the age format`,
    `on ${time} UTC`,
    "reader@example.com",
    report.details,
    report.name,
    report.message,
    `The link's id: ${id}. The link was made on ${time} UTC.`,
    `arrived between ${time} UTC and ${time} UTC. Downloads of them in all: 1.`,
    "5. Whom to contact",
  ])
    assert.ok(notice?.includes(part), part);
});

test("reports of anything else do not use up the emails for child sexual abuse", async () => {
  const { server, sent } = mailed(1);
  for (let i = 0; i < 3; i++) await reported(server);
  assert.equal(sent.length, 2); // one, and the note that there are more
  const urgent = { ...report, reason: "child-abuse" };
  for (let i = 0; i < 3; i++) await reported(server, urgent);
  assert.deepEqual(
    sent.slice(2).map((email) => email.subject),
    [
      "URGENT: child abuse report on almondtransfer.test",
      "URGENT: child abuse reports on almondtransfer.test: more than 1 today",
    ],
  );
});

test("at most the plan's number a day, then one note, then none until the next day; every report is kept", async () => {
  const { server, sent } = mailed(2);
  for (let i = 0; i < 4; i++) await reported(server);
  const [kept] = await rows(
    server.db,
    sql(`SELECT count(*) AS n FROM reports`),
  );
  assert.equal(Number(kept?.["n"]), 4);
  assert.deepEqual(
    sent.map((email) => email.subject),
    [
      "Abuse report on almondtransfer.test: Phishing or a scam",
      "Abuse report on almondtransfer.test: Phishing or a scam",
      "Abuse reports on almondtransfer.test: more than 2 today",
    ],
  );
  server.advance(DAY);
  await reported(server);
  assert.equal(sent.length, 4);
  assert.match(sent[3]?.subject ?? "", /^Abuse report on /);
});

test("a report that cannot be emailed is still kept, and the failure is reported", async () => {
  const { server, sent, failSending } = mailed();
  failSending();
  const id = await reported(server);
  const [kept] = await rows(
    server.db,
    sql(`SELECT count(*) AS n FROM reports WHERE request_id = ?`, id),
  );
  assert.equal(Number(kept?.["n"]), 1);
  assert.equal(sent.length, 0);
  assert.equal(server.errors.length, 1);
});
