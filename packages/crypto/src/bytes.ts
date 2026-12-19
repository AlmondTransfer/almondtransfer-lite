// Byte helpers shared by the format code.
import { base64urlnopad } from "@scure/base";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const utf8 = (text: string): Uint8Array => encoder.encode(text);

/** Decodes UTF-8, refusing invalid sequences. */
export const fromUtf8 = (bytes: Uint8Array): string => decoder.decode(bytes);

export function random(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Compares in a time that depends only on the length. */
export function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return difference === 0;
}

export const toBase64url = (bytes: Uint8Array): string =>
  base64urlnopad.encode(bytes);

/** Decodes base64url without padding. Refuses non-canonical text and, if given, any other length. */
export function fromBase64url(text: string, length?: number): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = base64urlnopad.decode(text);
  } catch {
    throw new Error("not base64url");
  }
  if (base64urlnopad.encode(bytes) !== text)
    throw new Error("not canonical base64url");
  if (length !== undefined && bytes.length !== length)
    throw new Error(`expected ${String(length)} bytes`);
  return bytes;
}

/** Parses a JSON object that has exactly the given fields. */
export function jsonObject(
  text: string,
  fields: readonly string[],
): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("expected a JSON object");
  const keys = Object.keys(value);
  if (
    keys.length !== fields.length ||
    !fields.every((field) => keys.includes(field))
  ) {
    throw new Error("unexpected JSON fields");
  }
  return value as Record<string, unknown>;
}

export function stringField(
  object: Record<string, unknown>,
  field: string,
  maxBytes: number,
): string {
  const value = object[field];
  if (typeof value !== "string" || utf8(value).length > maxBytes)
    throw new Error(`bad field: ${field}`);
  return value;
}

export function sizeField(
  object: Record<string, unknown>,
  field: string,
): number {
  const value = object[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`bad field: ${field}`);
  return value;
}
