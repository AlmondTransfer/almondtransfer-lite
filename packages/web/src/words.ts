// Sizes, times and error sentences, in plain words.

const KiB = 1024;
const MiB = KiB * 1024;
const GiB = MiB * 1024;

/** Sizes count in binary units and are shown as KB, MB and GB, as the limits are (DECISIONS D25). */
export function size(bytes: number): string {
  if (bytes < KiB) return `${String(bytes)} bytes`;
  if (bytes < MiB) return `${String(Math.max(1, Math.round(bytes / KiB)))} KB`;
  if (bytes < GiB) return `${trim(bytes / MiB, bytes < 10 * MiB ? 1 : 0)} MB`;
  return `${trim(bytes / GiB, 2)} GB`;
}

const trim = (value: number, digits: number) =>
  String(Number(value.toFixed(digits)));

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${String(count)} ${count === 1 ? one : many}`;

/** "PDF" for "form.pdf": a file's kind, as its name says it. */
export const typeLabel = (name: string) =>
  /\.([A-Za-z0-9]{1,4})$/.exec(name)?.[1]?.toUpperCase() ?? "FILE";

/** A time left: "2 days, 5 hours", "5 hours", "12 minutes", "less than a minute". */
export function timeLeft(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 1) return "less than a minute";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0)
    return hours > 0
      ? `${plural(days, "day")}, ${plural(hours, "hour")}`
      : plural(days, "day");
  if (hours > 0) return plural(hours, "hour");
  return plural(minutes, "minute");
}

/** The longest of a plan's times, in seconds: "3 days". */
export const longest = (times: readonly number[]) =>
  timeLeft(Math.max(...times) * 1000);

/** When something happened: "today at 10:42", "yesterday at 16:05", "Tuesday at 16:10", "3 Dec at 9:00". */
export function when(at: number, now = Date.now()): string {
  const time = new Intl.DateTimeFormat(undefined, {
    timeStyle: "short",
  }).format(at);
  const day = (t: number) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  const date =
    days < 7
      ? new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(at)
      : new Intl.DateTimeFormat(undefined, {
          day: "numeric",
          month: "short",
        }).format(at);
  return `${date} at ${time}`;
}

/** When a link ends, for someone who may be in another time zone: "Wednesday, December 23 at 10:42 AM EST". */
export const endsAt = (at: number) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);

/** The code of a failure from the client or the API. */
export const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "unknown";

/** The sentence for a failure code from the client or the API: what happened and what to do. */
export function problem(code: string): string {
  switch (code) {
    case "network":
    case "storage-unavailable":
    case "server-error":
      return "The site can't be reached right now. Check your connection and try again.";
    case "not-found":
      return "This link doesn't work any more. Ask for a new one.";
    case "expired":
      return "This link has ended. Ask for a new one.";
    case "closed":
      return "This request isn't taking files any more.";
    case "too-many-files":
      return "This request can't take that many files.";
    case "too-large":
      return "This request can't take that much. Choose less.";
    case "link-mismatch":
    case "unknown-format":
      return "This link doesn't match what our server holds, so it wasn't used. Ask for a new one.";
    case "too-many-tries":
      return "Too many tries from your connection. Please wait a minute and try again.";
    case "too-many-today":
      return "You've made many links today. Please try again tomorrow.";
    case "busy":
      return "Almond Transfer Lite is busy right now. Please try again later.";
    case "emails-off":
      return "This site doesn't send emails.";
    case "bad-email":
      return "That doesn't look like an email address. Check it and try again.";
    case "too-many-emails":
      return "We can't send another of these emails today. Look for ours in your spam folder, or try again tomorrow.";
    case "emails-busy":
      return "We can't send more of these emails today. Save your inbox link, and look there for your files.";
    case "email-failed":
      return "We couldn't send an email to that address. Check it and try again.";
    case "sharing-off":
      return "Sharing is turned off on this site for now. You can still ask for files.";
    case "nothing-shared":
      return "No file was uploaded. Try again.";
    case "too-many-reports":
      return "This link has been reported many times already. Thank you.";
    case "bad-link":
      return "This link is incomplete. Ask for the whole link.";
    case "bad-name":
      return "A file or folder name can't be used. Rename it and try again.";
    case "no-downloads-left":
      return "There are no downloads left for these files.";
    case "forbidden":
      return "This link doesn't work. Check that you have the whole link.";
    case "no-space":
      return "There isn't enough free space in this browser to save that. Try a computer with more space.";
    case "update-browser":
      return "This browser can't save files. Update it, or use another browser or a computer.";
    case "cannot-save":
      return "This browser can't save files here. Try another browser, or a normal (not private) window.";
    case "no-storage":
      return "Downloads don't work in this window. If it's a private window, open your link in a normal one.";
    case "human-check-failed":
      return "We couldn't check that you're a person. Reload the page and try again.";
    case "human-check-unavailable":
      return "The check that you're a person isn't working right now. Please try again in a few minutes.";
    case "check-failed":
      return "A file failed its check and was not saved. Nothing from it was kept.";
    case "download-failed":
      return "The download stopped, and what was saved so far was removed. Try again.";
    case "cancelled":
      return "";
    case "stopped":
      return "Stopped.";
    default:
      return "Something went wrong. Try again.";
  }
}
