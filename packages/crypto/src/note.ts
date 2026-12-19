// FORMAT.md section 3: the request card, which carries the name and message and vouches for the recipient.
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import {
  concat,
  fromUtf8,
  jsonObject,
  random,
  stringField,
  utf8,
} from "./bytes.ts";
import { SEALED_NOTE_MAX } from "./format.ts";
import { assertHybridRecipient } from "./keys.ts";

const VERSION = 0x01;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const NAME_MAX = 200;
const MESSAGE_MAX = 2000;

export interface Note {
  name: string;
  message: string;
}

const associatedData = (recipient: string): Uint8Array =>
  concat(
    utf8("almondtransfer.app/v1 note"),
    new Uint8Array([0]),
    utf8(recipient),
  );

export function sealNote(
  note: Note,
  noteKey: Uint8Array,
  recipient: string,
): Uint8Array {
  assertHybridRecipient(recipient);
  if (
    utf8(note.name).length > NAME_MAX ||
    utf8(note.message).length > MESSAGE_MAX
  ) {
    throw new Error("the name or message is too long");
  }
  const nonce = random(NONCE_LENGTH);
  const plaintext = utf8(
    JSON.stringify({ name: note.name, message: note.message }),
  );
  const sealed = chacha20poly1305(
    noteKey,
    nonce,
    associatedData(recipient),
  ).encrypt(plaintext);
  return concat(new Uint8Array([VERSION]), nonce, sealed);
}

/** Opens a sealed note. Fails if anything differs from what was sealed, the recipient included (C4). */
export function openNote(
  sealedNote: Uint8Array,
  noteKey: Uint8Array,
  recipient: string,
): Note {
  if (
    sealedNote.length > SEALED_NOTE_MAX ||
    sealedNote.length < 1 + NONCE_LENGTH + TAG_LENGTH
  ) {
    throw new Error("sealed note: bad length");
  }
  if (sealedNote[0] !== VERSION)
    throw new Error("sealed note: unknown version");
  const nonce = sealedNote.subarray(1, 1 + NONCE_LENGTH);
  const plaintext = chacha20poly1305(
    noteKey,
    nonce,
    associatedData(recipient),
  ).decrypt(sealedNote.subarray(1 + NONCE_LENGTH));
  const object = jsonObject(fromUtf8(plaintext), ["name", "message"]);
  return {
    name: stringField(object, "name", NAME_MAX),
    message: stringField(object, "message", MESSAGE_MAX),
  };
}
