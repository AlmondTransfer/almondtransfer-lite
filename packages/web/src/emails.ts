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
    title: "Confirm your email",
    about: "We'll email you when someone sends files to your inbox.",
    press: "Confirm my email",
    done: "You're all set",
    said: "We'll email you when someone sends files to your inbox.",
  },
  off: {
    title: "Stop these emails?",
    about: "We'll delete your address too.",
    press: "Stop these emails",
    done: "You won't get any more",
    said: "We've stopped these emails and deleted your address.",
  },
} as const;

/** `fragment`: the token in the email's link, after "stop." in the link that stops them. */
export function emailsPage(api: Api, id: string, fragment: string): void {
  const [, stop, token] = /^(stop\.)?([\w-]{43})$/.exec(fragment) ?? [];
  if (token === undefined) {
    notice(
      "Open the link again",
      "Go back to our email and press the button there.",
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
          done(words.done, words.said, id);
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
  notice(words.title, words.about, press, said);
}

function notice(title: string, sentence: string, ...more: HTMLElement[]): void {
  page({
    title,
    side: [h("h1", { class: "title" }, title)],
    main: [
      h("p", { class: "sent-text" }, sentence),
      more.length > 0
        ? h("div", { class: "gap" }, ...more)
        : h(
            "p",
            { class: "note" },
            h("a", { attrs: { href: "/" } }, "Back to the start"),
          ),
    ],
  });
}

/** The answer is in. Leads to the inbox where this browser remembers it. */
function done(title: string, sentence: string, id: string): void {
  page({
    title,
    side: [
      h("div", { class: "done-mark", attrs: { "aria-hidden": "true" } }),
      h("h1", { class: "title" }, title),
    ],
    main: [
      h("p", { class: "sent-text" }, sentence),
      inboxes.find(id) &&
        h(
          "div",
          { class: "gap" },
          h(
            "a",
            { class: "btn-main", attrs: { href: `/o/${id}` } },
            "Open your inbox",
            icons.arrow(),
          ),
        ),
      h("p", { class: "note" }, "You can close this page."),
    ],
  });
}
