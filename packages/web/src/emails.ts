// The page an email's link opens (DECISIONS D75): it turns the emails about an inbox on, or stops them.
// It asks for a press, because mail programs open links by themselves to check them.
import {
  answerEmail,
  type Api,
  type EmailAnswer,
} from "@almondtransfer-lite/client";
import { h, icons } from "./dom.ts";
import { button, page, status } from "./layout.ts";
import { inboxes } from "./store.ts";
import { codeOf, problem } from "./words.ts";

/** Set by the build: "1" on an instance that offers these emails (scripts/deploy.ts), for the pages that
 * explain them. The form itself asks the server (ask.ts). */
declare const EMAILS: string;
export const emailsOn = typeof EMAILS === "string" && EMAILS === "1";

const WORDS = {
  on: {
    title: "Get an email when files arrive?",
    about:
      "We'll write to this address when files arrive in your inbox, until its link ends.",
    press: "Yes, email me",
    done: "Emails are on",
    said: "We'll email you when files arrive. Every email has a link that stops them.",
  },
  off: {
    title: "Stop these emails?",
    about:
      "We'll delete your address and write no more about this inbox. Files can still arrive in it.",
    press: "Stop these emails",
    done: "Emails are off",
    said: "We deleted your address. Files can still arrive in your inbox.",
  },
} as const;

/** `fragment`: the token in the email's link, after "stop." in the link that stops them. */
export function emailsPage(api: Api, id: string, fragment: string): void {
  const [, stop, token] = /^(stop\.)?([\w-]{43})$/.exec(fragment) ?? [];
  if (token === undefined) {
    notice(
      "Open the link again",
      "This page opens from the link in our email. Open it there again.",
    );
    return;
  }
  const answer: EmailAnswer = stop === undefined ? "on" : "off";
  const words = WORDS[answer];
  const said = status();
  const press = button(
    words.press,
    "main",
    () => {
      press.disabled = true;
      answerEmail(api, id, token, answer).then(
        () => {
          notice(words.done, words.said, id);
        },
        (error: unknown) => {
          const code = codeOf(error);
          if (code === "not-found")
            notice(
              "These emails are off",
              "They were stopped, or the link they were about has ended.",
            );
          else {
            press.disabled = false;
            said.textContent = problem(code);
          }
        },
      );
    },
    icons.arrow(),
  );
  notice(words.title, words.about, undefined, press, said);
}

/** `inbox`: the request whose inbox to lead to, where this browser remembers it. */
function notice(
  title: string,
  sentence: string,
  inbox?: string,
  ...more: HTMLElement[]
): void {
  page({
    title,
    side: [
      h("p", { class: "eyebrow" }, "Emails about your inbox"),
      h("h1", { class: "title" }, title),
    ],
    main: [
      h("p", { class: "sent-text" }, sentence),
      ...(more.length > 0 ? [h("div", { class: "gap" }, ...more)] : []),
      inbox !== undefined && inboxes.find(inbox)
        ? h(
            "p",
            { class: "note" },
            h("a", { attrs: { href: `/o/${inbox}` } }, "Open your inbox"),
          )
        : more.length === 0 &&
          h(
            "p",
            { class: "note" },
            h("a", { attrs: { href: "/" } }, "Back to the start"),
          ),
    ],
  });
}
