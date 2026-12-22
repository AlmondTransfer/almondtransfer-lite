// Share files (D71; FORMAT.md section 1b): choose them, encrypt and upload them, then the one link that
// opens them. The link can delete nothing: what does stays in this browser (manage.ts).
import {
  createShare,
  deleteShare,
  finishShare,
  newDeliveryId,
  sendFile,
  shareLink,
  type Api,
  type CreatedShare,
  type ShareChoices,
} from "@almondtransfer-lite/client";
import { toBase64url } from "@almondtransfer-lite/crypto";
import { defaultPlan, NO_LIMIT } from "@almondtransfer-lite/server/plan";
import { h, icons } from "./dom.ts";
import {
  choices,
  chosen,
  duration,
  noteFields,
  optionsBox,
  working,
} from "./form.ts";
import { armHumanCheck, humanToken } from "./human.ts";
import { button, copy, page, status } from "./layout.ts";
import { holdPage } from "./leave.ts";
import {
  emailLink,
  mailto,
  passwordShown,
  qrCode,
  shareSheet,
} from "./links.ts";
import { passwordSection } from "./password.ts";
import type { Item, Picked } from "./picked.ts";
import { encodeSecret, shares } from "./store.ts";
import {
  allFiles,
  bytesOf,
  filePicker,
  keepUnsent,
  stoppedPage,
  uploadAll,
} from "./upload.ts";
import { codeOf, endsAt, plural, problem, size, timeLeft } from "./words.ts";

const plan = defaultPlan.share;

/** What stops these files being shared, or undefined. */
function stops(files: readonly Picked[]): string | undefined {
  if (files.length > plan.maxFiles)
    return `That is ${plural(files.length, "file")}; one link takes up to ${String(plan.maxFiles)}.`;
  if (bytesOf(files) > plan.maxBytes)
    return `That is ${size(bytesOf(files))}; one link takes up to ${size(plan.maxBytes)}.`;
  return undefined;
}

/** The form on the Share files tab. `over` opens the first page again. */
export function shareForm(api: Api, over: () => void): HTMLFormElement {
  armHumanCheck();
  const items: Item[] = [];
  const said = status();
  const note = noteFields({
    name: "Lease papers",
    message: "The signed copies are inside.",
  });
  const password = passwordSection(
    "Your files will open only with your link and this password.",
    "Give it to people separately from the link, for example by phone.",
  );
  const submit = button(
    "Encrypt and share",
    "main",
    () => {
      form.requestSubmit();
    },
    icons.arrow(),
    "btn-block send",
  );
  submit.type = "submit";
  const { parts, draw } = filePicker({
    items,
    ready: "Ready to share",
    hint: `Up to ${plural(plan.maxFiles, "file")}, ${size(plan.maxBytes)} in all`,
    go: submit,
    said,
    stops,
  });
  const form = h(
    "form",
    {
      on: {
        submit: (event) => {
          event.preventDefault();
          void share();
        },
      },
    },
    ...parts,
    h(
      "div",
      { class: "gap" },
      optionsBox(
        ...note.fields,
        password.section,
        h(
          "div",
          { class: "choices" },
          choices(
            "expiresIn",
            "Link works for",
            plan.expiresIn,
            24 * 3600,
            duration,
            h("p", { class: "hint" }, "Then the files are deleted."),
          ),
          choices(
            "downloadsPerFile",
            "Downloads per file",
            plan.downloadsPerFile,
            10,
            (value) => (value === NO_LIMIT ? "No limit" : String(value)),
          ),
        ),
      ),
    ),
    said,
    submit,
    h(
      "p",
      { class: "under-btn" },
      "You'll get one link to share. Only you can delete the files.",
    ),
    h("p", { class: "note" }, "No account. Nothing to install."),
  );

  async function share() {
    const chosenPassword = password.value();
    if (chosenPassword === null) return;
    const terms: ShareChoices = {
      ...note.values(),
      expiresIn: chosen(form, "expiresIn"),
      downloadsPerFile: chosen(form, "downloadsPerFile"),
      ...(chosenPassword !== undefined && { password: chosenPassword }),
    };
    submit.disabled = true;
    working(form, true);
    said.textContent = "Getting ready…";
    let created: CreatedShare;
    try {
      const check = await humanToken(() => {
        said.textContent = "Checking that you're a person…";
      });
      said.textContent = "Getting ready…";
      created = await createShare(api, terms, check);
    } catch (error) {
      working(form, false);
      draw(problem(codeOf(error)));
      return;
    }
    await upload(api, { created, terms, items, done: new Set(), over });
  }

  draw();
  return form;
}

/** A share being made. */
interface Sharing {
  created: CreatedShare;
  terms: ShareChoices;
  items: Item[];
  done: Set<Picked>;
  over: () => void;
}

const side = (title: string, ...more: (HTMLElement | false)[]) => [
  h("p", { class: "eyebrow is-quiet" }, "Your link"),
  h("h1", { class: "title" }, title),
  ...more,
];

async function upload(api: Api, sharing: Sharing): Promise<void> {
  const { created, items, done } = sharing;
  const { requestId } = created.to;
  const deliveryId = newDeliveryId();
  try {
    await uploadAll({
      items,
      done,
      words: {
        doing: "Uploading",
        did: "Uploaded",
        stop: "Stop",
        until: "you have your link",
      },
      side: side("Your link comes next."),
      send: (file, options) =>
        sendFile(api, created.to, file, {
          ...options,
          deliveryId,
          manageToken: created.manageToken,
        }),
      finished: async () => {
        readyPage(
          sharing,
          await finishShare(api, requestId, created.manageToken),
        );
      },
    });
  } catch (error) {
    const code = codeOf(error);
    const all = allFiles(items).length;
    stoppedPage({
      title: code === "stopped" ? "Stopped." : "Uploading stopped.",
      side: side("Nothing is shared yet."),
      said: h(
        "p",
        { class: "sent-text" },
        `${code === "stopped" ? "" : problem(code) + " "}${String(done.size)} of ${plural(all, "file")} were uploaded.`,
      ),
      again: done.size === all ? "Try again" : "Encrypt and share the rest",
      goOn: () => {
        void upload(api, sharing);
      },
      over: () => {
        // What was uploaded goes now; if that fails, within a day (D71).
        deleteShare(api, requestId, created.manageToken).catch(() => undefined);
        sharing.over();
      },
    });
  }
}

function readyPage(
  { created, terms, items }: Sharing,
  expiresAt: number,
): void {
  keepUnsent(false);
  const files = allFiles(items);
  const { requestId } = created.to;
  const { password } = terms;
  const link = shareLink(
    location.origin,
    requestId,
    created.secret,
    created.password,
  );
  const kept = shares.save({
    id: requestId,
    secret: encodeSecret(created.secret),
    ...(created.password && {
      password: true,
      root: toBase64url(created.root),
    }),
    manageToken: toBase64url(created.manageToken),
    name: terms.name,
    createdAt: Date.now(),
    expiresAt,
  });
  for (const key of [
    created.secret,
    created.root,
    created.manageToken,
    created.to.uploadKey,
  ])
    key.fill(0);

  // Asks before the page is left until the link has been taken, and the password if there is one, which
  // is never shown again (D62).
  const release = holdPage();
  const untaken = new Set(
    password === undefined ? ["link"] : ["link", "password"],
  );
  const taken = (what: string) => {
    untaken.delete(what);
    if (untaken.size === 0) release();
  };
  const linkTaken = () => {
    taken("link");
  };
  const text = h("p", { class: "linktext", attrs: { id: "share-link" } }, link);
  const copyButton = button(
    "Copy link",
    "main",
    () => {
      void copy(link, copyButton, text).then((copied) => {
        if (copied) linkTaken();
      });
    },
    icons.copy(),
  );
  const qr = qrCode(link, "your link", linkTaken);
  const one = files.length === 1;
  const what = one ? "a file" : plural(files.length, "file");
  const email = emailLink(
    "Email the link",
    "quiet",
    mailto(
      "",
      terms.name
        ? `I've shared "${terms.name}" with you`
        : `I've shared ${what} with you`,
      [
        "Hi,",
        `I've shared ${what} with you. You can open ${one ? "it" : "them"} here:`,
        link,
        terms.message,
        password !== undefined &&
          "You'll need a password to open the link. I'll give it to you separately.",
        `The link stops working on ${endsAt(expiresAt)}, so please download ${one ? "it" : "them"} before then. You don't need an account.`,
        password === undefined
          ? "Please keep the link to yourself, because anyone who has it can open what's inside."
          : "Please keep the link to yourself.",
        "Thanks!",
      ],
    ),
    linkTaken,
  );
  const passwordParts =
    password === undefined
      ? undefined
      : passwordShown(password, "share-password", "quiet", () => {
          taken("password");
        });
  const summary = [
    plural(files.length, "file"),
    size(bytesOf(files)),
    `works for ${timeLeft(terms.expiresIn * 1000)}`,
    terms.downloadsPerFile === NO_LIMIT
      ? "no limit on downloads"
      : plural(terms.downloadsPerFile, "download"),
    password !== undefined && "password on",
  ]
    .filter((item) => item !== false)
    .map((item) => item.replaceAll(" ", "\u00a0")) // each item on one line
    .join(" · ");

  page({
    title: "Your link",
    side: [
      h("div", { class: "done-mark", attrs: { "aria-hidden": "true" } }),
      ...side(
        "Your link is ready to share.",
        h("p", { class: "lede" }, summary),
      ),
    ],
    main: [
      h(
        "section",
        { class: "share", attrs: { "aria-labelledby": "share-title" } },
        h(
          "div",
          { class: "card-head" },
          h("span", { class: "tag" }, "Share"),
          h(
            "h2",
            { class: "card-title", attrs: { id: "share-title" } },
            "Your link",
          ),
        ),
        h(
          "p",
          { class: "open-warn" },
          icons.warn(),
          password === undefined
            ? h(
                "span",
                {},
                h("b", {}, "Anyone with this link can open the files."),
                " Give it only to the people they are for.",
              )
            : h(
                "span",
                {},
                h(
                  "b",
                  {},
                  "Anyone with this link and the password can open the files.",
                ),
                " Give people the password separately, for example by phone. It isn't shown again.",
              ),
        ),
        text,
        h(
          "div",
          { class: "card-actions" },
          copyButton,
          email,
          shareSheet(terms.name || "Files for you", link, linkTaken),
          qr.toggle,
        ),
        qr.box,
        passwordParts?.field,
        passwordParts &&
          h("div", { class: "card-actions" }, passwordParts.copyButton),
      ),
      h(
        "section",
        { class: "inbox-card", attrs: { "aria-labelledby": "yours-title" } },
        h(
          "div",
          { class: "card-head" },
          h("span", { class: "tag" }, "Yours"),
          h(
            "h2",
            { class: "card-title", attrs: { id: "yours-title" } },
            kept ? "Delete them any time" : "They delete themselves",
          ),
        ),
        kept
          ? h(
              "p",
              { class: "card-text" },
              "Only this browser can delete them early. ",
              h("b", {}, "The link can't delete anything."),
            )
          : h(
              "p",
              { class: "card-text" },
              "This window doesn't remember what you share, so nobody can delete the files early. They are deleted when the link ends.",
            ),
        kept &&
          h(
            "div",
            { class: "card-actions" },
            h(
              "a",
              {
                class: "lime-link",
                attrs: {
                  href: `/m/${requestId}`,
                  target: "_blank",
                  rel: "noopener noreferrer",
                },
              },
              "See or delete your files",
              h("span", { class: "vh" }, " (opens in a new tab)"),
              icons.arrow(),
            ),
          ),
      ),
      h(
        "p",
        { class: "more" },
        h(
          "a",
          { class: "btn-quiet", attrs: { href: "/" } },
          "Share more files",
        ),
      ),
    ],
  });
}
