// Questions people ask, answered in plain words. Like "How it works", it says only what the code makes
// true (THREAT-MODEL.md, "Claims" and "Limits").
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, type Child } from "./dom.ts";
import { emailsOn } from "./emails.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import { securityUrl, selfHostUrl, sourceUrl } from "./product.ts";
import { size, timeLeft } from "./words.ts";

const plan = defaultPlan;
const { share } = plan;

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
        "Should I share files, or ask for them?",
        "Share when you have the files: you get one link, and anyone with it can open them. Ask when someone else has them: they send the files to your private inbox, and only you can open them. If only one person may see your files, have them ask you: then nobody else can open what you send, even with the link.",
      ),
      question(
        "Who can open files I share?",
        "Anyone with the link, until it ends. Give it only to the people the files are for. For more protection, turn on Password and give people the password separately, for example by phone.",
      ),
      question(
        "Can I delete files I shared, or copy the link again?",
        "Yes, on the browser where you shared them: open this site, and they're listed on the first page. There you can copy the link, see how often each file was downloaded, and delete one file or all of them. The link itself can't delete anything. If that browser forgets them, nobody can delete them early, but they're still deleted when the link ends.",
      ),
      question(
        "Why ask for files, instead of having them sent?",
        "When you ask, your browser makes a key that only you hold. The link you share lets people lock files to that key, so only you can open them: not us, and not anyone else who has the link. The people sending need no account and nothing to install.",
      ),
      question(
        "What does post-quantum mean?",
        "Quantum computers may one day break much of the encryption used today. Files here are protected by two methods together: ML-KEM, a standard designed to resist quantum computers, and X25519, a well-tested classic one. Someone would have to break both.",
      ),
      question(
        "What does end-to-end mean?",
        "Files are encrypted on the device they leave and decrypted only on the device that opens them. On the way and in storage, they stay encrypted.",
      ),
      question(
        "Who can open files sent to my inbox?",
        "Only someone with your inbox link, or the browser where you asked. Keep your inbox link private.",
      ),
      emailsOn &&
        question(
          "Can I get an email when files arrive?",
          "Yes, if you want one. After you ask for files, enter your email address, then open the link in the email we send you. From then on we write when files arrive. Our email can't include your inbox link, because we never see it: its button opens your inbox in the browser where you asked. For any other device, press Email it to myself when you get your links, and your own mail app sends the link to you. Every email from us has a link that stops them.",
        ),
      question(
        "Can I send a link by email?",
        "Yes. Email the link opens your own mail app, with the message already written. It's sent by you, not by us: the link holds a key that we must never see. Mail providers can see what you email, so whoever can read that mail could open files you share, or your inbox if you emailed its link to yourself. A password that isn't in the email protects against that.",
      ),
      question(
        "Can I add a password?",
        "Yes, to files you share and to your inbox. Turn on Password before you make the link. Then the link opens the files only with the password, except on the browser where you made it. The password never leaves the device it is typed on. Nobody can reset it, not even us.",
      ),
      question(
        "What can you see?",
        "File sizes, how many files there are, when they were sent and downloaded, and IP addresses. Never the files, or their names or folders. The name and message you write only if someone with your link reports it.",
      ),
      question(
        "How long are files kept?",
        `For the time you choose, at most ${longest}. Files you share are deleted when their link ends; files sent to your inbox, that long after they arrive. You can delete them sooner. The one exception is when we must keep them longer for the police.`,
      ),
      question(
        "What are the limits?",
        `Sharing: up to ${String(share.maxFiles)} files and ${size(share.maxBytes)} in all with each link, and ${String(plan.sharesPerVisitorPerDay)} links a day. You choose how often each file can be downloaded, or set no limit. Asking: up to ${String(Math.max(...plan.maxFiles))} files and ${size(Math.max(...plan.maxBytes))} in all, and each file can be downloaded up to ${String(Math.max(...plan.downloadsPerFile))} times. Every link works for up to ${longest}.`,
      ),
      question(
        "Do I need an account?",
        "No, and nothing to install. It works in your web browser.",
      ),
      question(
        "I lost my inbox link. What now?",
        "On the browser where you asked, open this site: your inbox is listed on the first page. If you emailed the link to yourself or saved it as a file, search your mail or files for \u201cMy inbox link\u201d. Without any of these, nobody can open the files, not even us. They are deleted when their time runs out.",
      ),
      question(
        "Can I trust the files I receive?",
        "We can't see inside them, and we don't know who sent or shared them. Open only files you expect, from people you trust.",
      ),
      question(
        "Someone sent me a link that looks wrong.",
        "The words that come with a link are written by the person who made it, and we don't know who they are. Send files only to people you trust, and open only what you expect. To tell us about a link used for phishing, malware or other abuse, ",
        h("a", { attrs: { href: "/report" } }, "report it"),
        ".",
      ),
      humanCheckOn &&
        question(
          "Why do I sometimes need to tick a box?",
          "It shows you're a person, so bots can't misuse the service. The check comes from Cloudflare and runs in a separate frame when you share files, ask for them, send them or report a link. Cloudflare sees your IP address and your browser, but not your files, your links or your keys.",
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
