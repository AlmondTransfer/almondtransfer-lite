// Writes qr.json: QR codes made by another implementation, node-qrcode 1.5.4 (MIT), for
// packages/web/test/qr.test.ts. It is not a dependency of this project. To make them again:
//   mkdir /tmp/qrvec && cd /tmp/qrvec && npm install --ignore-scripts --save-exact qrcode@1.5.4
//   NODE_PATH=/tmp/qrvec/node_modules node <this file> > <this folder>/qr.json
// Each vector: the bytes (hex), the version and mask asked for, and the SHA-256 of the modules, row by
// row, "1" for dark and "0" for light. Byte mode and level M only, as the app uses.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import process from "node:process";

const require = createRequire(import.meta.url);
const QRCode = require("qrcode");

function bytes(seed, length) {
  let x = seed;
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

function make(data, options) {
  return QRCode.create([{ data, mode: "byte" }], {
    errorCorrectionLevel: "M",
    ...options,
  });
}

function modules(qr) {
  let text = "";
  for (let i = 0; i < qr.modules.size * qr.modules.size; i++)
    text += qr.modules.data[i] ? "1" : "0";
  return createHash("sha256").update(text).digest("hex");
}

function vector(data, version, mask) {
  const qr = make(data, { version, maskPattern: mask });
  if (qr.version !== version || qr.maskPattern !== mask)
    throw new Error("node-qrcode did not use the version and mask asked for");
  return {
    data: data.toString("hex"),
    version,
    mask,
    size: qr.modules.size,
    modules: modules(qr),
  };
}

/** The most bytes that version holds, found by asking node-qrcode. */
function capacity(version) {
  let low = 0;
  let high = 3000;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    try {
      make(bytes(1, mid), { version });
      low = mid;
    } catch {
      high = mid - 1;
    }
  }
  return low;
}

const vectors = [];
const capacities = [];
for (let version = 1; version <= 40; version++) {
  const full = capacity(version);
  capacities.push(full);
  vectors.push(vector(bytes(version, full), version, version % 8));
  const short = Math.min(full, 1 + ((version * 7) % 20));
  vectors.push(vector(bytes(version + 100, short), version, (version + 3) % 8));
}

const fake = (fill, length) => Buffer.alloc(length, fill).toString("base64url");
const links = [
  `https://almondtransfer.app/r/${fake(1, 16)}#${fake(2, 32)}`,
  `https://staging.almondtransfer.app/r/${fake(3, 16)}#${fake(4, 32)}`,
  `https://files.a-rather-long-name-for-a-self-hosted-instance.example.org/r/${fake(5, 16)}#${fake(6, 32)}`,
];
for (const link of links) {
  const data = Buffer.from(link, "utf8");
  const version = make(data, {}).version;
  for (let mask = 0; mask < 8; mask++)
    vectors.push(vector(data, version, mask));
}

// The smallest version that holds the bytes, as node-qrcode chooses it.
const smallest = [1, 14, 15, 100, 500, 1000, 2331].map((length) => ({
  length,
  version: make(bytes(7, length), {}).version,
}));

process.stdout.write(
  `${JSON.stringify({ made_with: "node-qrcode 1.5.4", capacities, smallest, vectors }, null, 1)}\n`,
);
