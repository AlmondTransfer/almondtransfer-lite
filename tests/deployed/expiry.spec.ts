// A request's time on a deployed instance (THREAT-MODEL.md, C5; L7): once its link's time is up nothing
// is accepted or issued, though its owner can still delete it, and a download URL stops working after its
// five minutes, refused by the bucket itself. It takes ten minutes: run with pnpm test:deployed:expiry.
//
// Seen failing on 2026-12-19 against a local server (Node and Garage): with download URLs signed for an
// hour (the bucket still served the file), and with the expiry check removed (the request still opened).
import { expect, test } from "@playwright/test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createRequest,
  newDeliveryId,
  openRequest,
  sendFile,
} from "../../packages/client/src/index.ts";
import { requesterKeys, toBase64url } from "../../packages/crypto/src/index.ts";
import { defaultPlan } from "../../packages/server/src/plan.ts";
import { api, call } from "./api.ts";
import { checkToken } from "./page.ts";

const check = checkToken === undefined ? {} : { check: checkToken };
const until = (at: number) => sleep(Math.max(0, at - Date.now()));

test("after its time nothing is accepted or issued, and a download URL works for its five minutes only", async () => {
  const created = await createRequest(
    api,
    {
      name: "Expiry test",
      message: "",
      expiresIn: Math.min(...defaultPlan.expiresIn),
      maxBytes: Math.min(...defaultPlan.maxBytes),
      maxFiles: 10,
      downloadsPerFile: 5,
    },
    checkToken,
  );
  const id = created.requestId;
  const owner = {
    ownerToken: toBase64url(requesterKeys(created.root).ownerToken),
  };
  const bytes = crypto.getRandomValues(new Uint8Array(1000));
  await sendFile(
    api,
    await openRequest(api, id, created.linkKey),
    {
      name: "expiry.bin",
      type: "application/octet-stream",
      size: bytes.length,
      stream: () => new Blob([bytes]).stream(),
    },
    { deliveryId: newDeliveryId(), path: "", ...check },
  );
  const start = () =>
    call("POST", `/api/requests/${id}/files`, {
      size: 100,
      deliveryId: newDeliveryId(),
      ...check,
    });
  const pending = await start();
  expect(pending.status).toBe(201);
  const { fileId: pendingId, uploadToken } = pending.body as {
    fileId: string;
    uploadToken: string;
  };
  const listed = await call("POST", `/api/requests/${id}/list`, owner);
  const [file] = listed.body["files"] as { fileId: string }[];
  if (file === undefined) throw new Error("no file listed");
  const calls = [
    () => call("GET", `/api/requests/${id}`),
    start,
    () =>
      call("POST", `/api/files/${pendingId}/parts`, {
        uploadToken,
        first: 1,
        count: 1,
      }),
    () => call("POST", `/api/requests/${id}/list`, owner),
    () => call("POST", `/api/files/${file.fileId}/download`, owner),
  ];
  for (const [index, made] of calls.entries())
    expect([200, 201], `before: call ${String(index)}`).toContain(
      (await made()).status,
    ); // positive control

  const issued = await call(
    "POST",
    `/api/files/${file.fileId}/download`,
    owner,
  );
  const issuedAt = Date.now();
  const url = issued.body["url"] as string;
  expect((await fetch(url)).status).toBe(200); // positive control
  await until(issuedAt + defaultPlan.downloadUrlSeconds * 1000 + 15_000);
  const late = await fetch(url);
  console.log(
    `a download URL after its time: the bucket answered ${String(late.status)}`,
  );
  expect(late.status).toBeGreaterThanOrEqual(400);
  expect(late.status).toBeLessThan(500);

  await until(created.expiresAt + 15_000);
  for (const [index, made] of calls.entries()) {
    const reply = await made();
    expect(reply.status, `after: call ${String(index)}`).toBe(410);
    expect(reply.body["error"]).toBe("expired");
  }
  const complete = await call("POST", `/api/files/${pendingId}/complete`, {
    uploadToken,
    etags: ['"x"'],
    card: toBase64url(new TextEncoder().encode("age-encryption.org/v1\n")),
  });
  expect(complete.status).toBe(410);
  const deleted = await call("POST", `/api/requests/${id}/delete`, owner);
  expect(deleted.status).toBe(200);
});
