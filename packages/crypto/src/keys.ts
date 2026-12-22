// FORMAT.md sections 1, 1a and 2: the private link's secret, an optional password, and everything derived
// from them.
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import { identityToRecipient } from "age-encryption";
import { random, utf8 } from "./bytes.ts";

export const KEY_LENGTH = 32;
const SALT = utf8("almondtransfer.app/v1");

/** HKDF-SHA-256 (RFC 5869) with the format's fixed salt and a purpose label. */
export function derive(ikm: Uint8Array, label: string): Uint8Array {
  if (ikm.length !== KEY_LENGTH)
    throw new Error("derive: the input must be 32 bytes");
  return hkdf(sha256, ikm, SALT, utf8(label), KEY_LENGTH);
}

/**
 * Argon2id's costs (FORMAT.md §1a): RFC 9106 §4, the "SECOND RECOMMENDED option", for memory-constrained
 * environments: t = 3 passes, p = 4 lanes, m = 2^16 KiB (64 MiB), a 128-bit salt and a 256-bit tag.
 */
export const ARGON2ID = { t: 3, p: 4, m: 2 ** 16, dkLen: KEY_LENGTH } as const;
const PASSWORD_SALT_LENGTH = 16;

/** The password as Argon2id takes it: Unicode NFC, so the same password typed anywhere gives the same bytes. */
export const passwordBytes = (password: string): Uint8Array =>
  utf8(password.normalize("NFC"));

/**
 * The root of the requester's keys when the request has a password (FORMAT.md §1a): the private link's
 * secret and the password together. Without a password, the root is the secret itself.
 */
export async function passwordRoot(
  secret: Uint8Array,
  password: string,
): Promise<Uint8Array> {
  if (secret.length !== KEY_LENGTH)
    throw new Error("passwordRoot: the secret must be 32 bytes");
  if (password === "") throw new Error("passwordRoot: no password");
  const saltKey = derive(secret, "password salt");
  const salt = saltKey.slice(0, PASSWORD_SALT_LENGTH);
  const bytes = passwordBytes(password);
  const stretched = await argon2idAsync(bytes, salt, ARGON2ID);
  const ikm = new Uint8Array(2 * KEY_LENGTH);
  ikm.set(secret);
  ikm.set(stretched, KEY_LENGTH);
  const root = hkdf(sha256, ikm, SALT, utf8("password"), KEY_LENGTH);
  for (const buffer of [saltKey, salt, bytes, stretched, ikm]) buffer.fill(0);
  return root;
}

/** A new private-link secret. */
export const newSecret = (): Uint8Array => random(KEY_LENGTH);

/** The token that adds and deletes a share's files (FORMAT.md section 1b): random, not derived, so nobody
 * with the share's link can work it out. */
export const newManageToken = (): Uint8Array => random(KEY_LENGTH);

export interface RequesterKeys {
  /** The age hybrid identity, `AGE-SECRET-KEY-PQ-1…`. */
  identity: string;
  ownerToken: Uint8Array;
  linkKey: Uint8Array;
}

export function requesterKeys(secret: Uint8Array): RequesterKeys {
  const identityBytes = derive(secret, "identity");
  const identity = bech32
    .encodeFromBytes("AGE-SECRET-KEY-PQ-", identityBytes)
    .toUpperCase();
  identityBytes.fill(0);
  return {
    identity,
    ownerToken: derive(secret, "owner token"),
    linkKey: derive(secret, "request link"),
  };
}

export interface SenderKeys {
  noteKey: Uint8Array;
  uploadKey: Uint8Array;
}

/** The keys a sender derives from the request link's key. */
export function senderKeys(linkKey: Uint8Array): SenderKeys {
  return {
    noteKey: derive(linkKey, "note"),
    uploadKey: derive(linkKey, "upload"),
  };
}

/** The public key of an identity: an `age1pq1…` hybrid recipient. */
export const recipientOf = (identity: string): Promise<string> =>
  identityToRecipient(identity);

/** What the server stores to check the owner token, or a share's manage token. */
export const ownerTokenHash = (ownerToken: Uint8Array): Uint8Array =>
  sha256(ownerToken);

/** Refuses anything but a hybrid post-quantum recipient (CLAUDE.md §4: hybrid always). */
export function assertHybridRecipient(recipient: string): void {
  if (!recipient.startsWith("age1pq1"))
    throw new Error("not a hybrid post-quantum recipient");
}
