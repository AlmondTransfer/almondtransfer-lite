// "How it works": the technical detail, kept off the main screens (PRODUCT.md). It says only what the
// code makes true (THREAT-MODEL.md, "Claims" and "Limits").
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h } from "./dom.ts";
import { emailsOn } from "./emails.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import { longest, size } from "./words.ts";

const plan = defaultPlan;
const { share } = plan;
/** Set by the build: "1" on an instance whose pages, check page and bucket take post-quantum key exchange
 * in TLS, as on Cloudflare (scripts/deploy.ts; checked by tests/deployed/tls.spec.ts; D61). */
declare const POST_QUANTUM_TLS: string;
const postQuantumTls =
  typeof POST_QUANTUM_TLS === "string" && POST_QUANTUM_TLS === "1";

function section(
  title: string,
  ...paragraphs: (string | false)[]
): HTMLElement {
  return h(
    "section",
    { class: "how" },
    h("h2", {}, title),
    ...paragraphs.map((text) => text && h("p", {}, text)),
  );
}

export function howPage(): void {
  page({
    title: "How it works",
    side: [
      h("h1", { class: "title" }, "How it works"),
      h(
        "p",
        { class: "lede" },
        "Your files are encrypted on your device, and it takes a link we never see to open them. This page explains how that works and what it can't do.",
      ),
    ],
    main: [
      section(
        "When you share files",
        "Your browser makes a key and uses it to encrypt each file, along with its name and folder, before uploading anything. The key goes in the link, after the # sign. Browsers don't send that part of a link to any server, so we never get the key and can't open your files.",
        "Anyone who has the link can open the files, and their browser decrypts them as they download. Adding or deleting files takes a second key, which stays in your browser and is never in the link.",
        "If you add a password, the key is made from the link and the password together (Argon2id, then HKDF). The password never leaves the browser it's typed in, and we can't tell whether you used one. Send it to people separately from the link.",
      ),
      section(
        "When you ask for files",
        "Your browser makes a key that only you have. People with the link you share can lock files to that key, but they can't open them. The key itself is in your inbox link, after the # sign, and browsers don't send that part of a link to any server.",
        "The sender's browser encrypts each file, along with its name and folder, before sending it. We store the encrypted files and can't open them. Your browser decrypts them as you download them.",
        "A password works the same way here. Your key is made from the inbox link and the password together.",
      ),
      section(
        "The encryption",
        "Files are end-to-end encrypted with a post-quantum hybrid, ML-KEM-768 with X25519. If one of the two is ever broken, the other still protects your files.",
        "They're stored in the open age format (age-encryption.org/v1).",
        postQuantumTls &&
          "Connections to this site and its storage also use post-quantum key exchange when your browser supports it.",
      ),
      section(
        "What we can see",
        "We can see how many files there are, how big they are, when they were sent and downloaded, and IP addresses.",
        "We count the links, files, bytes and downloads each day so we can run the service and stop abuse. There are no IP addresses, file names or contents in those counts.",
        "There's a limit on how many links one connection can make in a day. To enforce it, we keep a coded form of the IP address until the day ends and then delete it.",
        emailsOn &&
          "If you ask for an email when files arrive, we see your address. We delete it within a day after your link ends. The email tells you how many files came. It can't tell you their names or include your inbox link, because we don't have either.",
        "If someone reports a link, we see what they wrote. We also see the name and message that came with the link, because their browser sends them with the report.",
        humanCheckOn &&
          "When you share files, ask for them, send them or report a link, Cloudflare checks that you're a person. Cloudflare sees your IP address and details of your browser. The check runs in a separate frame, where it can't see your files, links or keys.",
        `We keep these details for ${String(plan.keepRowsDays)} days after a link ends, and reports for ${String(plan.keepReportsDays)} days. A copy of each report also goes to the people who run this site, and they keep it for as long as they need to deal with the abuse.`,
      ),
      section(
        "Limits",
        `A link to files you share works for up to ${longest(share.expiresIn)}, and the files are deleted when it ends. A link that asks for files works for up to ${longest(plan.expiresIn)}, and each file is deleted at most ${longest(plan.expiresIn)} after it arrives. You can delete them sooner, and deleted files are gone from our storage within minutes.`,
        "We may take a link down and delete its files early if it's used to break the law or our rules. We only keep files longer when we have to for the police, and they stay encrypted.",
        `A link you share can hold up to ${String(share.maxFiles)} files, ${size(share.maxBytes)} in all. When you ask for files, you can receive up to ${String(Math.max(...plan.maxFiles))}, ${size(Math.max(...plan.maxBytes))} in all.`,
        "When you ask for files, anyone who has the link can send you some, and you can't tell who sent what.",
      ),
      section(
        "What it can't protect against",
        "Anyone who has a link to your shared files can open them and can pass the link on.",
        "Anyone who has your inbox link can open the files in your inbox, so keep it private.",
        "If you set a password, they need that too. They can still try to guess it on their own computer, so use a long one or the one we suggest.",
        "Like every website that encrypts in the browser, this one depends on the code it sends you. If the site were hacked, it could send you altered code.",
        "Your browser remembers your inboxes and the files you shared, so you can open or delete them without a link. A private window forgets them when you close it, so save your inbox link.",
      ),
    ],
  });
}
