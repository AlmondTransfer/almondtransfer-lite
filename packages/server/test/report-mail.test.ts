// Each abuse report is emailed to the operator whole (report-mail.ts; DECISIONS D50), against a scripted
// client, on node:sqlite and on D1: what the email holds, the daily cap, and a report that cannot be
// sent is still kept.
//
// Seen failing on 2026-12-18:
// - "emailed whole": with the report not emailed; and with the start of what happened in the subject.
// - "at most": with no daily cap.
// - "cannot be emailed": with a failed send not caught (the report answered server-error).
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPlan } from "../src/plan.ts";
import { rows, sql } from "../src/sql.ts";
import { createRequest, newRequester, newServer } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

function mailed(reportEmailsPerDay = defaultPlan.reportEmailsPerDay) {
  const sent: { subject: string; text: string }[] = [];
  let fail = false;
  const server = newServer(
    { ...defaultPlan, reportEmailsPerDay },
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
