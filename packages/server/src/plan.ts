// DECISIONS D19: every limit in one place. The API reads them from the plan it is given and hard-codes
// no limit anywhere else (L7). Whoever runs an instance can pass a different plan.

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** The "Downloads per file" choice that sets no limit; shares offer it (D71). */
export const NO_LIMIT = 0;

export interface Plan {
  /** "Link works for" choices, in seconds; each file is kept as long after it arrives (PRODUCT.md). */
  readonly expiresIn: readonly number[];
  /** "Size limit" choices: the files' own bytes, all files together (DECISIONS D25). */
  readonly maxBytes: readonly number[];
  /** "Files allowed" choices. */
  readonly maxFiles: readonly number[];
  /** Files a request may start beyond those it allows, for uploads that fail or are given up (D68). */
  readonly spareStarts: number;
  /** "Downloads per file" choices. */
  readonly downloadsPerFile: readonly number[];
  /** Shares (D71): files their own sender shares with one link. */
  readonly share: {
    /** False refuses new shares; those already made go on until they end. */
    readonly on: boolean;
    /** "Link works for" choices, in seconds, counted from when the last file has arrived. */
    readonly expiresIn: readonly number[];
    /** "Downloads per file" choices. */
    readonly downloadsPerFile: readonly number[];
    /** The files' own bytes, all files together. */
    readonly maxBytes: number;
    readonly maxFiles: number;
    /** How long its files may take to arrive, in seconds. A share not finished by then is deleted. */
    readonly uploadSeconds: number;
  };
  /** Upload part size in bytes; every part but the last has it. At least 5 MiB (S3 and R2). */
  readonly partSize: number;
  /** The most part URLs one call returns. */
  readonly partUrlsPerCall: number;
  /** How long a part URL works, in seconds. */
  readonly partUrlSeconds: number;
  /** How long an upload may go without its sender asking for part URLs before it is cancelled, in
   * seconds. A sender at work asks again within half of partUrlSeconds and the time one part takes. */
  readonly quietUploadSeconds: number;
  /** How long a download URL works, in seconds (ARCHITECTURE.md: at most 5 minutes). */
  readonly downloadUrlSeconds: number;
  /** How long after its last download URL a file with no downloads left is removed, in seconds, so
   * that download can finish (DECISIONS D46). */
  readonly drainedGraceSeconds: number;
  /** Files a delete removes from the bucket at once; the sweep removes the rest. */
  readonly removeAtOnce: number;
  /** Days the rows of a deleted or ended request are kept, then purged. */
  readonly keepRowsDays: number;
  /** Days raw usage records are kept; their daily totals are kept after (D19). */
  readonly keepUsageDays: number;
  /** Days abuse reports are kept. */
  readonly keepReportsDays: number;
  /** What a report does besides its email is each instance's own setting, and nothing unless it is set (D73):
   * how long after it the link is taken down, in seconds, unless the operator keeps it (0: never), and
   * whether one of child sexual abuse locks its link at once. */
  readonly takedownAfterSeconds: number;
  readonly holdReported: boolean;
  /** Days a locked link's files are kept while no notice to the police is recorded (D73). */
  readonly holdDays: number;
  /** Days they are kept after the day of that notice: Canada's 21 (S.C. 2011, c. 4, s. 4). */
  readonly noticeDays: number;
  /** Calls a minute from one visitor (D48): to the API at all, to ask for files, to start a file, to
   * report. On Workers the same numbers are in wrangler.jsonc's rate-limiting bindings. */
  readonly rates: {
    readonly api: number;
    readonly ask: number;
    readonly file: number;
    readonly report: number;
  };
  /** New requests a day from one visitor (D48; PRODUCT.md, "Limits"). */
  readonly requestsPerVisitorPerDay: number;
  /** New shares a day from one visitor (D71). */
  readonly sharesPerVisitorPerDay: number;
  /** Abuse reports emailed to the operator a day; the rest wait in the database (D50). Those of child
   * sexual abuse are counted apart, so no flood of others hides them. */
  readonly reportEmailsPerDay: number;
  /** Emails to the owners of requests a day, all together (D75). First emails, which ask someone to confirm
   * their address, are sent only while less than half are used, so asking for many stops no other. */
  readonly emailsPerDay: number;
  /** First emails a day asked for by one visitor, and sent to one address (D75). */
  readonly confirmsPerVisitorPerDay: number;
  readonly confirmsPerAddressPerDay: number;
  /** Service-wide thresholds (D19, D47): at 80% the operator is alerted; past 100% new requests and
   * uploads are refused. Downloads are only alerted on. Days are UTC. */
  readonly safeguards: {
    readonly storedBytes: number;
    readonly newBytesPerDay: number;
    readonly requestsPerDay: number;
    readonly downloadsPerDay: number;
  };
}

/** The limits in PRODUCT.md. */
export const defaultPlan: Plan = {
  expiresIn: [10 * 60, 60 * 60, 24 * 60 * 60, 3 * 24 * 60 * 60],
  maxBytes: [10 * MiB, 100 * MiB, 1 * GiB, 5 * GiB],
  maxFiles: [1, 10, 25, 40, 50],
  spareStarts: 100,
  downloadsPerFile: [1, 2, 3, 5],
  share: {
    on: true,
    expiresIn: [
      10 * 60,
      60 * 60,
      24 * 60 * 60,
      3 * 24 * 60 * 60,
      5 * 24 * 60 * 60,
    ],
    downloadsPerFile: [1, 5, 10, NO_LIMIT],
    maxBytes: 3 * GiB,
    maxFiles: 20,
    uploadSeconds: 24 * 60 * 60,
  },
  partSize: 16 * MiB,
  partUrlsPerCall: 20,
  partUrlSeconds: 15 * 60,
  quietUploadSeconds: 60 * 60,
  downloadUrlSeconds: 5 * 60,
  drainedGraceSeconds: 6 * 60 * 60,
  removeAtOnce: 10,
  keepRowsDays: 30,
  keepUsageDays: 30,
  keepReportsDays: 180,
  takedownAfterSeconds: 0,
  holdReported: false,
  holdDays: 30,
  noticeDays: 21,
  rates: { api: 600, ask: 10, file: 120, report: 5 },
  requestsPerVisitorPerDay: 20,
  sharesPerVisitorPerDay: 5,
  reportEmailsPerDay: 50,
  emailsPerDay: 100,
  confirmsPerVisitorPerDay: 10,
  confirmsPerAddressPerDay: 2,
  safeguards: {
    storedBytes: 200 * GiB,
    newBytesPerDay: 100 * GiB,
    requestsPerDay: 2000,
    downloadsPerDay: 10_000,
  },
};

const TUNABLE = {
  rates: ["api", "ask", "file", "report"],
  safeguards: [
    "storedBytes",
    "newBytesPerDay",
    "requestsPerDay",
    "downloadsPerDay",
  ],
} as const;

/** The default plan with an instance's own per-visitor limits and safeguards: `overrides` is JSON of
 * the same shape holding only those, as whole numbers above zero (the PLAN setting, D48);
 * `"share": false` to turn sharing off (D71); and what a report does (D73). Anything else is refused, so a mistake stops the server
 * instead of loosening a limit unseen. */
export function planWith(overrides: string | undefined): Plan {
  if (overrides === undefined || overrides === "") return defaultPlan;
  const given: unknown = JSON.parse(overrides);
  const count = (value: unknown, what: string): number => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
      throw new Error(`PLAN: ${what} must be a whole number above zero`);
    return value;
  };
  if (typeof given !== "object" || given === null || Array.isArray(given))
    throw new Error("PLAN: not an object");
  const plan = {
    ...defaultPlan,
    rates: { ...defaultPlan.rates },
    safeguards: { ...defaultPlan.safeguards },
  };
  for (const [key, value] of Object.entries(given as Record<string, unknown>)) {
    if (
      key === "requestsPerVisitorPerDay" ||
      key === "sharesPerVisitorPerDay" ||
      key === "emailsPerDay" ||
      key === "confirmsPerVisitorPerDay" ||
      key === "confirmsPerAddressPerDay" ||
      key === "takedownAfterSeconds"
    ) {
      plan[key] = count(value, key);
      continue;
    }
    if (key === "share") {
      if (typeof value !== "boolean")
        throw new Error("PLAN: share must be true or false");
      plan.share = { ...plan.share, on: value };
      continue;
    }
    if (key === "holdReported") {
      if (typeof value !== "boolean")
        throw new Error("PLAN: holdReported must be true or false");
      plan.holdReported = value;
      continue;
    }
    if (key !== "rates" && key !== "safeguards")
      throw new Error(`PLAN: ${key} cannot be set`);
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error(`PLAN: ${key} is not an object`);
    const allowed: readonly string[] = TUNABLE[key];
    for (const [name, number] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (!allowed.includes(name))
        throw new Error(`PLAN: ${key}.${name} cannot be set`);
      (plan[key] as Record<string, number>)[name] = count(
        number,
        `${key}.${name}`,
      );
    }
  }
  // A takedown deletes files, and the police may need those.
  if (plan.takedownAfterSeconds > 0 && !plan.holdReported)
    throw new Error("PLAN: takedownAfterSeconds needs holdReported");
  return plan;
}
