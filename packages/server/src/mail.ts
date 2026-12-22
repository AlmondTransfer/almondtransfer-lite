// Sending email to the people who use an instance (notices.ts; DECISIONS D75). An instance without it
// offers no emails. worker.ts sends through Cloudflare; main.ts through any service that takes httpMail's
// POST. No error here names an address, as errors are logged.

export interface Message {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface Mail {
  /** The app's own address, for the links in the emails: never a request's Host, which anyone can set. */
  readonly origin: string;
  readonly send: (message: Message) => Promise<void>;
}

/** The HTML Standard's valid email address, with a dot in its domain. */
const EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
export const isEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && EMAIL.test(value);

/** The mailbox an address most likely reaches, for counting only: large mail services ignore capitals,
 * dots and what follows a "+", so one person has any number of addresses. */
export function mailbox(email: string): string {
  const at = email.lastIndexOf("@");
  const name = email.slice(0, at).replace(/\+.*$/, "").replaceAll(".", "");
  return (name + email.slice(at)).toLowerCase();
}

/** The app's address as given in the settings. */
export function appOrigin(value: string): string {
  const url = new URL(value);
  if (url.origin !== value || !/^https?:$/.test(url.protocol))
    throw new Error(
      "APP_ORIGIN must be an address such as https://example.com",
    );
  return value;
}

/** Sends each message as a POST of JSON (from, to, subject, text, html) with `key` as a bearer token. */
export function httpMail(url: string, key: string, from: string) {
  return async (message: Message): Promise<void> => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ from, ...message }),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error("mail: the email service can't be reached");
    }
    await response.body?.cancel();
    if (!response.ok)
      throw new Error(
        `mail: the email service answered ${String(response.status)}`,
      );
  };
}
