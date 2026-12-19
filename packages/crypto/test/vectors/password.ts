// Makes password.json: FORMAT.md §1a computed with Node's own node:crypto (OpenSSL's Argon2id and HKDF),
// independent of @noble/hashes, which the app uses. Run by hand: node packages/crypto/test/vectors/password.ts
// These values are a cross-check against a second implementation, not external test vectors: they are
// never called "verified". Argon2id itself has the RFC 9106 §5.3 vector (password.test.ts).
import { argon2Sync, hkdfSync } from "node:crypto";
import { writeFileSync } from "node:fs";

const SALT = "almondtransfer.app/v1";
const hkdf = (ikm: Buffer, label: string) =>
  Buffer.from(hkdfSync("sha256", ikm, SALT, label, 32));

const secrets = [
  Buffer.from(Array.from({ length: 32 }, (_, i) => i)),
  Buffer.alloc(32, 0xff),
  Buffer.from(
    "8e6c4f1a2b3d5e7f90a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5061",
    "hex",
  ),
];
const passwords = [
  "correct horse battery staple",
  "k7mq-2xvp-9trh-4wn3",
  "Mot de passe très sûr",
  "パスワードは長くて安全です",
];
const cases = secrets.flatMap((secret, i) => {
  const password = passwords[i % passwords.length] ?? "";
  return [password, passwords[(i + 3) % passwords.length] ?? ""].map((word) => {
    const salt = hkdf(secret, "password salt").subarray(0, 16);
    const stretched = argon2Sync("argon2id", {
      message: Buffer.from(word.normalize("NFC"), "utf8"),
      nonce: salt,
      parallelism: 4,
      tagLength: 32,
      memory: 2 ** 16,
      passes: 3,
    });
    const root = hkdf(Buffer.concat([secret, stretched]), "password");
    return {
      secret: secret.toString("hex"),
      password: word,
      salt: salt.toString("hex"),
      stretched: stretched.toString("hex"),
      root: root.toString("hex"),
      ownerToken: hkdf(root, "owner token").toString("hex"),
      linkKey: hkdf(root, "request link").toString("hex"),
    };
  });
});
writeFileSync(
  new URL("password.json", import.meta.url),
  `${JSON.stringify({ made: "node:crypto (OpenSSL) argon2Sync and hkdfSync", cases }, null, 2)}\n`,
);
console.log(`${String(cases.length)} cases`);
