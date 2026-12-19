// Who runs this instance, for its terms of service and privacy notice (D56). scripts/deploy.ts sets it
// from the instance's settings; an instance without it shows neither page, as their words describe the
// hosted service on Cloudflare.
declare const OPERATOR: string;

export interface Operator {
  /** The legal name, such as a company's. */
  readonly name: string;
  /** Whose laws govern the terms, such as a province and a country. */
  readonly law: string;
  /** Where to write about privacy and the terms. */
  readonly privacy: string;
  /** Where to write about abuse. */
  readonly abuse: string;
}

const raw = typeof OPERATOR === "string" ? OPERATOR : "";
export const operator: Operator | undefined =
  raw === "" ? undefined : (JSON.parse(raw) as Operator);
