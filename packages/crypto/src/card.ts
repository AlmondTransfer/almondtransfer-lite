// FORMAT.md section 4: each file's card, which carries its name, folder, type and size.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Decrypter, Encrypter } from "age-encryption";
import {
  concat,
  equal,
  fromBase64url,
  fromUtf8,
  jsonObject,
  sizeField,
  stringField,
  toBase64url,
  utf8,
} from "./bytes.ts";
import { CARD_MAX } from "./format.ts";
import { assertHybridRecipient } from "./keys.ts";

const TAG_LENGTH = 32;
const NAME_MAX = 255;
const TYPE_MAX = 127;
const PATH_MAX = 1024;
const FIELDS = ["name", "path", "type", "size", "header"];

export interface FileInfo {
  name: string;
  /** The folders the file was in, joined with "/"; "" for a file chosen on its own. */
  path: string;
  type: string;
  size: number;
}

export interface Card extends FileInfo {
  /** SHA-256 of the body's age header. */
  header: Uint8Array;
}

/** Seals a card to the recipient, tagged with the upload key. `bodyHeader` is the body's age header. */
export async function sealCard(
  info: FileInfo,
  bodyHeader: Uint8Array,
  uploadKey: Uint8Array,
  recipient: string,
): Promise<Uint8Array> {
  assertHybridRecipient(recipient);
  const m = utf8(
    JSON.stringify({
      name: info.name,
      path: info.path,
      type: info.type,
      size: info.size,
      header: toBase64url(sha256(bodyHeader)),
    }),
  );
  checkInfo(jsonObject(fromUtf8(m), FIELDS));
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const card = await encrypter.encrypt(concat(hmac(sha256, uploadKey, m), m));
  if (card.length > CARD_MAX) throw new Error("card too large");
  return card;
}

/** Opens a card and checks its tag: a card not made with the upload key fails (C9). */
export async function openCard(
  card: Uint8Array,
  identity: string,
  uploadKey: Uint8Array,
): Promise<Card> {
  if (card.length > CARD_MAX) throw new Error("card too large");
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  const plaintext = await decrypter.decrypt(card);
  if (plaintext.length <= TAG_LENGTH) throw new Error("card too short");
  const m = plaintext.subarray(TAG_LENGTH);
  if (!equal(plaintext.subarray(0, TAG_LENGTH), hmac(sha256, uploadKey, m))) {
    throw new Error("card: the tag does not match");
  }
  const object = jsonObject(fromUtf8(m), FIELDS);
  return {
    ...checkInfo(object),
    header: fromBase64url(stringField(object, "header", 43), 32),
  };
}

function checkInfo(object: Record<string, unknown>): FileInfo {
  const path = stringField(object, "path", PATH_MAX);
  if (path !== "" && !path.split("/").every(isFolderName))
    throw new Error("bad field: path");
  return {
    name: stringField(object, "name", NAME_MAX),
    path,
    type: stringField(object, "type", TYPE_MAX),
    size: sizeField(object, "size"),
  };
}

// No separator or control character (FORMAT.md section 4).
// eslint-disable-next-line no-control-regex
const FOLDER_NAME = /^[^/\\\u0000-\u001f\u007f]+$/u;

/** A folder name that is safe to recreate: not empty, not "." or "..", no separator or control character. */
export function isFolderName(name: string): boolean {
  return name !== "." && name !== ".." && FOLDER_NAME.test(name);
}
