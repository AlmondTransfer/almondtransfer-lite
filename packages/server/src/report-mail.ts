// Each abuse report goes to the operator whole (DECISIONS D50), through the safeguards' alert channel
// (Deps.alert: email on the hosted service, the log on Node): at most plan.reportEmailsPerDay a day,
// then one note that more are waiting in the database. A report is stored before it is sent, so one
// that cannot be sent is still kept.
import type { Deps } from "./api.ts";
import { rows, sql } from "./sql.ts";

const DAY = 24 * 60 * 60 * 1000;

const REASONS: Record<string, string> = {
  phishing: "Phishing or a scam",
  malware: "Malware",
  copyright: "Copyright",
  other: "Something else",
};

export interface StoredReport {
  readonly id: string;
  readonly at: number;
  readonly requestId: string;
  readonly reason: string;
  readonly details: string;
  readonly email: string;
  readonly name: string;
  readonly message: string;
}

/** The email for one report: the subject holds nothing a stranger wrote. */
export function reportEmail(
  where: string,
  report: StoredReport,
): [subject: string, text: string] {
  const reason = REASONS[report.reason] ?? report.reason;
  const time = new Date(report.at).toISOString().slice(0, 16).replace("T", " ");
  const given = (value: string) => (value === "" ? "(none)" : value);
  return [
    `Abuse report on ${where}: ${reason}`,
    [
      `Someone reported a request on ${where}.`,
      "",
      `Reason: ${reason}`,
      `Request: ${report.requestId}`,
      `Report: ${report.id}`,
      `Time: ${time} UTC`,
      `Reporter's email: ${given(report.email)}`,
      "",
      "Everything below was written by strangers and is not checked: links in it may be dangerous.",
      "The request's name and message are as the reporter's browser read them from the link.",
      "",
      "What happened:",
      report.details,
      "",
      "The request's name:",
      given(report.name),
      "",
      "The request's message:",
      given(report.message),
      "",
    ].join("\n"),
  ];
}

export async function mailReport(
  deps: Pick<Deps, "db" | "plan" | "alert" | "onError">,
  where: string,
  report: StoredReport,
): Promise<void> {
  if (!deps.alert) return;
  const dayStart = Math.floor(report.at / DAY) * DAY;
  const [today] = await rows(
    deps.db,
    sql(`SELECT count(*) AS n FROM reports WHERE at >= ?`, dayStart),
  );
  const count = Number(today?.["n"] ?? 0);
  const cap = deps.plan.reportEmailsPerDay;
  if (count > cap + 1) return;
  const [subject, text] =
    count <= cap
      ? reportEmail(where, report)
      : [
          `Abuse reports on ${where}: more than ${String(cap)} today`,
          `More than ${String(cap)} reports came in today on ${where}. The rest of today's are kept in the database, and not emailed.\n`,
        ];
  try {
    await deps.alert(subject, text);
  } catch (error) {
    deps.onError?.(error);
  }
}
