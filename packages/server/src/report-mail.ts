// Each abuse report goes to the operator whole (DECISIONS D50), through the safeguards' alert channel
// (Deps.alert: email on the hosted service, the log on Node): at most plan.reportEmailsPerDay a day,
// then one note that more are waiting in the database. A report is stored before it is sent, so one
// that cannot be sent is still kept. One of child sexual abuse is marked urgent, is counted apart, and
// holds a notice ready for the police (D73), with what Canada's regulations ask of it (SOR/2011-292, s. 11).
import type { Deps } from "./api.ts";
import { CHILD_ABUSE, REASONS, type Reason } from "./reasons.ts";
import { rows, sql, type Row } from "./sql.ts";

const DAY = 24 * 60 * 60 * 1000;

export interface StoredReport {
  readonly id: string;
  readonly at: number;
  readonly requestId: string;
  readonly reason: Reason;
  readonly details: string;
  readonly email: string;
  readonly name: string;
  readonly message: string;
}

const time = (at: unknown) =>
  `${new Date(Number(at)).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const given = (value: string) => (value === "" ? "(none)" : value);

/** What becomes of the link, from where the request stands after it (statusStatement). */
function effect(id: string, standing: Row): string {
  if (standing["deleted_at"] !== null) return "The link was already gone.";
  if (standing["kept_at"] !== null)
    return "You chose to keep this link after an earlier report, so it stays until you take it down.";
  const how = `see docs/TAKEDOWN.md: the command takes ${id}.`;
  return standing["takedown_at"] === null
    ? `The link still works. To take it down, ${how}`
    : `The link comes down by itself at ${time(standing["takedown_at"])}, and its files are deleted. To keep it, or to take it down now, ${how}`;
}

/** The email for one report: the subject holds nothing a stranger wrote. */
export function reportEmail(
  where: string,
  report: StoredReport,
  standing: Row,
): [subject: string, text: string] {
  const reason = REASONS[report.reason];
  return [
    `Abuse report on ${where}: ${reason}`,
    [
      `Someone reported a request on ${where}.`,
      "",
      `Reason: ${reason}`,
      `Request: ${report.requestId}`,
      `Report: ${report.id}`,
      `Time: ${time(report.at)}`,
      `Reporter's email: ${given(report.email)}`,
      "",
      effect(report.requestId, standing),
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

/** What is held of a locked request, for the notice. */
const evidence = (id: string) =>
  sql(
    `SELECT r.created_at, count(f.id) AS files, coalesce(sum(f.body_size), 0) AS bytes,
            min(f.arrived_at) AS first, max(f.arrived_at) AS last,
            coalesce(sum(r.downloads_per_file - f.downloads_left), 0) AS downloads,
            (SELECT email FROM notices WHERE request_id = r.id AND confirmed_at IS NOT NULL) AS owner
     FROM requests r LEFT JOIN files f ON f.request_id = r.id AND f.state = 'complete'
     WHERE r.id = ?`,
    id,
  );

/** The email for a report of child sexual abuse, with a notice to send to the police. */
export function urgentEmail(
  where: string,
  report: StoredReport,
  standing: Row,
  held: Row,
  noticeDays: number,
): [subject: string, text: string] {
  const files = Number(held["files"]);
  const state =
    standing["held_until"] !== null
      ? `The link is locked: nobody can use it, and its files are\nkept for the police until ${time(standing["held_until"])}. They are then deleted, unless you do step 3.`
      : standing["deleted_at"] !== null
        ? "The link was already gone."
        : "The link still works.\nLock it first, with --hold: nobody can then use it, and its files are kept for the police.";
  return [
    `URGENT: child abuse report on ${where}`,
    [
      `Someone reported child sexual abuse on ${where}. ${state}`,
      "",
      "What to do now (the commands are in docs/TAKEDOWN.md):",
      "1. Do not open the link or go looking for the material.",
      "2. Unless the report is plainly a mistake, send the notice below to your local police as soon as you can.",
      "   Fill in what is in [brackets].",
      `3. Record the day you sent it, with --notified. The files are then kept for ${String(noticeDays)} days after it.`,
      "4. Save a copy with --export, and keep it offline in a safe place.",
      "5. Tell nobody that you told the police: not the link's owner, and not the reporter.",
      "",
      `Request: ${report.requestId}`,
      `Report: ${report.id}`,
      "",
      "What the reporter wrote is not checked, and links in it may be dangerous.",
      "",
      "---------- Notice to the police ----------",
      "",
      `We run ${where}, a website where people share encrypted files with a link. We were told that it was used to`,
      "share child sexual abuse and exploitation material.",
      "",
      "1. The offence",
      "[In Canada: making, distributing, possessing or accessing child sexual abuse and exploitation material,",
      "Criminal Code, subsections 163.1(2) to (4.1).]",
      "",
      "2. The material",
      files === 0
        ? "We no longer hold any of its files."
        : `${String(files)} encrypted file${files === 1 ? "" : "s"}, ${String(held["bytes"])} bytes in all, in the age format (age-encryption.org/v1).`,
      "The files are encrypted before they reach us. We cannot open them, so we do not know what they show, their",
      "names or their types. What we know of them is what the reporter wrote, below.",
      "",
      "3. How we found out",
      `Through the report page of our website, on ${time(report.at)}.`,
      `The reporter's email: ${given(report.email)}`,
      "The reporter wrote:",
      report.details,
      "",
      "The name and the message that came with the link, as the reporter's browser showed them:",
      given(report.name),
      given(report.message),
      "",
      "4. Other evidence we hold",
      `The link's id: ${report.requestId}. The link was made on ${time(held["created_at"])}.`,
      ...(files === 0
        ? []
        : [
            `Its files arrived between ${time(held["first"])} and ${time(held["last"])}. Downloads of them in all: ${String(held["downloads"])}.`,
          ]),
      ...(typeof held["owner"] === "string"
        ? [
            `Whoever made the link confirmed this address, to be told when files arrive: ${held["owner"]}`,
          ]
        : []),
      "We hold the encrypted files, their sizes and times, and this report. We have no accounts, and we keep no",
      "names or IP addresses. [Our hosting company, NAME, may hold more about connections.]",
      "The files open only with the full link, including the part after the # sign, which is never sent to us. The",
      "reporter, or anyone else who was given the link, may still have it.",
      "",
      "5. Whom to contact",
      "[Your company, your name and title, phone number and email address]",
      "",
      "---------- End of the notice ----------",
      "",
    ].join("\n"),
  ];
}

export async function mailReport(
  deps: Pick<Deps, "db" | "plan" | "alert" | "onError">,
  where: string,
  report: StoredReport,
  /** Where the request stands after the report (statusStatement). */
  standing: Row,
): Promise<void> {
  if (!deps.alert) return;
  const urgent = report.reason === CHILD_ABUSE;
  const dayStart = Math.floor(report.at / DAY) * DAY;
  const [today] = await rows(
    deps.db,
    sql(
      `SELECT count(*) AS n FROM reports WHERE at >= ? AND (reason = ?) = ?`,
      dayStart,
      CHILD_ABUSE,
      urgent ? 1 : 0,
    ),
  );
  const count = Number(today?.["n"] ?? 0);
  const cap = deps.plan.reportEmailsPerDay;
  if (count > cap + 1) return;
  const [subject, text] =
    count > cap
      ? [
          `${urgent ? "URGENT: child abuse" : "Abuse"} reports on ${where}: more than ${String(cap)} today`,
          `More than ${String(cap)} of these reports came in today on ${where}. The rest of today's are kept in the database, and not emailed.\n`,
        ]
      : urgent
        ? urgentEmail(
            where,
            report,
            standing,
            (await rows(deps.db, evidence(report.requestId)))[0] ?? {},
            deps.plan.noticeDays,
          )
        : reportEmail(where, report, standing);
  try {
    await deps.alert(subject, text);
  } catch (error) {
    deps.onError?.(error);
  }
}
