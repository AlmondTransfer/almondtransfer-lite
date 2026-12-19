// Suggested passwords (FORMAT.md §1a): characters drawn uniformly from crypto.getRandomValues. Characters
// that look alike (I, O, l, 0, 1) are left out, so a password can be read aloud or copied by hand.
import { random } from "./bytes.ts";

export const PASSWORD_SETS = {
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  lower: "abcdefghijkmnopqrstuvwxyz",
  digits: "23456789",
  symbols: "!#$%&*+-=?@^_",
} as const;
export type PasswordSet = keyof typeof PASSWORD_SETS;

/** The fewest characters an own password may have, and the range a suggested one may have. */
export const PASSWORD_MIN = 12;
export const SUGGESTED_MAX = 64;

function alphabetOf(sets: readonly PasswordSet[]): string {
  const chosen = new Set(sets);
  if (chosen.size === 0)
    throw new Error("password: choose a kind of character");
  return [...chosen].map((set) => PASSWORD_SETS[set]).join("");
}

function checkLength(length: number): void {
  if (
    !Number.isSafeInteger(length) ||
    length < PASSWORD_MIN ||
    length > SUGGESTED_MAX
  )
    throw new Error(
      `password: from ${String(PASSWORD_MIN)} to ${String(SUGGESTED_MAX)} characters`,
    );
}

export function suggestPassword(
  length: number,
  sets: readonly PasswordSet[],
): string {
  checkLength(length);
  const alphabet = alphabetOf(sets);
  // A byte is used only below the largest multiple of the alphabet's size, so every character is
  // equally likely.
  const limit = 256 - (256 % alphabet.length);
  let password = "";
  while (password.length < length) {
    const bytes = random(2 * length);
    for (const byte of bytes)
      if (byte < limit && password.length < length)
        password += alphabet[byte % alphabet.length] ?? "";
    bytes.fill(0);
  }
  return password;
}

/** How many bits a suggested password's choices give: its length times log2 of the alphabet's size. */
export function passwordBits(
  length: number,
  sets: readonly PasswordSet[],
): number {
  checkLength(length);
  return length * Math.log2(alphabetOf(sets).length);
}

/** An own password's length, in characters as people count them (code points, after NFC). */
export const passwordLength = (password: string): number =>
  Array.from(password.normalize("NFC")).length;
