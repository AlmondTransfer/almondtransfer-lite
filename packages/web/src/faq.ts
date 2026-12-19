// Questions people ask, answered in plain words. Like "How it works", it says only what the code makes
// true (THREAT-MODEL.md, "Claims" and "Limits").
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, type Child } from "./dom.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import { securityUrl, selfHostUrl, sourceUrl } from "./product.ts";
import { size, timeLeft } from "./words.ts";

const plan = defaultPlan;

function question(title: string, ...answer: Child[]): HTMLElement {
  return h(
    "section",
    { class: "how faq" },
    h("h2", {}, title),
    h("p", {}, ...answer),
  );
}

export function faqPage(): void {
  const longest = timeLeft(Math.max(...plan.expiresIn) * 1000);
  page({
    title: "Frequently asked questions",
    side: [
      h("h1", { class: "title" }, "Frequently asked questions"),
      h(
        "p",
        { class: "lede" },
        "Short answers. For the technical detail, see ",
        h("a", { class: "lime-link", attrs: { href: "/how" } }, "How it works"),
        ".",
      ),
    ],
    main: [
      question(
        "Why ask for files, instead of having them sent?",
        "When you ask, your browser makes a key that only you hold. The link you share lets people lock files to that key, so only you can open them: not us, and not anyone else who has the link. The people sending need no account and nothing to install.",
      ),
      question(
        "Can I send files with it?",
        "Not directly. To send someone files, ask them to make a request here and share its link with you. Then only they can open what you send.",
      ),
      question(
        "What does post-quantum mean?",
        "Quantum computers may one day break much of the encryption used today. Files here are protected by two methods together: ML-KEM, a standard designed to resist quantum computers, and X25519, a well-tested classic one. Someone would have to break both.",
      ),
      question(
        "What does end-to-end mean?",
        "Files are encrypted on the sender's device and decrypted only on yours. On the way and in storage, they stay encrypted.",
      ),
      question(
        "Who can open my files?",
        "Only someone with your inbox link, or the browser where you asked. Keep your inbox link private.",
      ),
      question(
        "Can I protect my inbox with a password?",
        "Yes. Turn on Password when you ask for files. Then your inbox link opens your files only with the password, except on the browser where you asked. The password never leaves your device. Nobody can reset it, not even us.",
      ),
      question(
        "What can you see?",
        "File sizes, how many files there are, when they were sent, and IP addresses. Never the files, or their names or folders. Your request's name and message only if someone with your link reports it.",
      ),
      question(
        "How long are files kept?",
        `For the time you choose when you ask, at most ${longest} after they arrive. You can delete them sooner.`,
      ),
      question(
        "What are the limits?",
        `Each request takes up to ${String(Math.max(...plan.maxFiles))} files and ${size(Math.max(...plan.maxBytes))} in all. A link works for up to ${longest}, and each file can be downloaded up to ${String(Math.max(...plan.downloadsPerFile))} times.`,
      ),
      question(
        "Do I need an account?",
        "No, and nothing to install. It works in your web browser.",
      ),
      question(
        "I lost my inbox link. What now?",
        "On the browser where you asked, open this site: your inbox is listed on the first page. Anywhere else, nobody can open the files, not even us. They are deleted when their time runs out.",
      ),
      question(
        "Can I trust the files I receive?",
        "Anyone with your link can send you files, and we can't see inside them. Open only files you expect, from people you trust.",
      ),
      question(
        "Someone sent me a link that looks wrong.",
        "Each request is written by the person who made it, and we don't know who they are. Send files only to people you trust. To tell us about a link used for phishing, malware or other abuse, ",
        h("a", { attrs: { href: "/report" } }, "report it"),
        ".",
      ),
      humanCheckOn &&
        question(
          "Why do I sometimes need to tick a box?",
          "It shows you're a person, so bots can't misuse the service. The check comes from Cloudflare and runs in a separate frame when you ask for files, send them or report a link. Cloudflare sees your IP address and your browser, but not your files, your links or your keys.",
        ),
      question(
        "Is it free?",
        "Yes. There are no ads, and no tracking scripts.",
      ),
      question(
        "Is it open source?",
        "Yes. Anyone can read and check the code, and run their own copy. ",
        h("a", { attrs: { href: sourceUrl } }, "See the code"),
        ".",
      ),
      question(
        "Can I host it myself?",
        "Yes. On your own server, one command sets up the site and its storage. It can also use storage you already have, such as Cloudflare R2. ",
        h("a", { attrs: { href: selfHostUrl } }, "Instructions"),
        ".",
      ),
      question(
        "Has it been checked by security experts?",
        "Not yet by an outside firm. Its encryption follows published specifications, and anyone can read its code. To report a security problem, ",
        h("a", { attrs: { href: securityUrl } }, "tell us privately"),
        ".",
      ),
    ],
  });
}
