// The terms of service and the privacy notice, in this project's own words (D51, D56). They say only
// what the code makes true for an instance deployed by scripts/deploy.ts on Cloudflare (THREAT-MODEL.md,
// "Claims"); the numbers come from the plan. Change UPDATED with the words.
import { defaultPlan } from "@almondtransfer-lite/server/plan";
import { h, type Child } from "./dom.ts";
import { emailsOn } from "./emails.ts";
import { humanCheckOn } from "./human.ts";
import { page } from "./layout.ts";
import type { Operator } from "./operator.ts";
import { sourceUrl } from "./product.ts";
import { timeLeft } from "./words.ts";

const plan = defaultPlan;
const UPDATED = "December 22, 2026";

const section = (title: string, ...body: Child[]) =>
  h("section", { class: "how legal" }, h("h2", {}, title), ...body);
const p = (...parts: Child[]) => h("p", {}, ...parts);
const list = (...items: (string | false)[]) =>
  h("ul", {}, ...items.map((item) => item && h("li", {}, item)));
const link = (href: string, text: string) => h("a", { attrs: { href } }, text);
const mail = (address: string) => link(`mailto:${address}`, address);
/** Ends a sentence with a name, which may itself end with a full stop, as "Inc." does. */
const ended = (name: string) => (name.endsWith(".") ? name : `${name}.`);

function legalPage(title: string, main: HTMLElement[]): void {
  page({
    title,
    side: [
      h("h1", { class: "title" }, title),
      h("p", { class: "lede" }, `Last updated ${UPDATED}.`),
    ],
    main,
  });
}

export function termsPage(operator: Operator): void {
  const longest = timeLeft(Math.max(...plan.expiresIn) * 1000);
  legalPage("Terms of service", [
    section(
      "The service",
      p(
        `Almond Transfer Lite lets you share files with one link, and ask anyone for files. Files are encrypted on the device they leave. We can't open them. It's free and needs no account. It's run by ${operator.name} ("we"). By using it, you agree to these terms.`,
      ),
    ),
    section(
      "Your files and links",
      list(
        "Only send files you have the right to share.",
        "Anyone with a link to files you shared, and the password if you set one, can open them and pass the link on. You're responsible for what you share and whom you give the link to.",
        "Keep your inbox link private, and your password if you set one. Anyone who has them can open your files. We can't recover them, and without them nobody can open the files, including us.",
        "When you ask for files, anyone with your link to share can send you some. Only open files you trust.",
        `Files are deleted when their time runs out: those you share when the link ends, at most ${longest} after you share them, and those sent to you at most ${longest} after they arrive. Keep your own copies. This isn't a backup service.`,
      ),
    ),
    section(
      "Don't use it to",
      list(
        "break the law, or help anyone else break it;",
        "share sexual material involving minors, in any form;",
        "send malware, or anything meant to harm or break into devices or accounts;",
        "deceive people, for example with a link that pretends to come from a bank, a government or anyone you're not;",
        "share material that infringes copyright or other rights;",
        "harass, threaten or spam anyone;",
        "overload or attack the service, or get around its limits, for example with bots.",
      ),
    ),
    section(
      "Abuse",
      p(
        "We can't see what's in files, so we act on reports and on what we can see. We may stop a link and delete its files at any time, without notice. To report a link, use ",
        link("/report", "Report abuse"),
        " at the bottom of any page, or write to ",
        mail(operator.abuse),
        ".",
      ),
      p(
        "Where a serious crime may be involved, such as child sexual abuse, we may instead keep a link's files, encrypted as they are, past their time, and give them to the police with what we hold about the link.",
      ),
    ),
    section(
      "Changes",
      p(
        "We may change the limits or the service, or stop it, at any time. When these terms change, we update the date above. Using the service after a change means you accept the new terms.",
      ),
    ),
    section(
      "Open source",
      p(
        link(sourceUrl, "The code"),
        " is open source under the ",
        link(
          "https://www.gnu.org/licenses/agpl-3.0.html",
          "GNU Affero General Public License, version 3",
        ),
        `. These terms cover the service at ${location.hostname}. Anyone who runs their own copy sets their own terms.`,
      ),
    ),
    section(
      "No guarantees",
      p(
        "The service is free and provided as it is, without warranties. We work to keep it safe and running, but we don't promise it will always be available or free of errors, or that files will never be lost.",
      ),
    ),
    section(
      "Liability",
      p(
        "As far as the law allows, we're not liable for any loss from using the service or from not being able to use it, including lost files or data. Nothing here limits rights you have by law that can't be limited.",
      ),
    ),
    section(
      "Law",
      p(`These terms are governed by the laws of ${ended(operator.law)}`),
    ),
    section("Questions", p("Write to ", mail(operator.privacy), ".")),
  ]);
}

export function privacyPage(operator: Operator): void {
  const longest = timeLeft(Math.max(...plan.expiresIn) * 1000);
  const rows = `${String(plan.keepRowsDays)} days`;
  legalPage("Privacy notice", [
    section(
      "In short",
      p(
        `We can't open your files or read their names. No accounts, no ads, no tracking scripts, no cookies. We keep a few details about each link, such as sizes and times, for ${rows} after it ends.`,
      ),
    ),
    section(
      "Who we are",
      p(
        `Almond Transfer Lite at ${location.hostname} is run by ${ended(operator.name)} Questions or requests: `,
        mail(operator.privacy),
        ".",
      ),
    ),
    section(
      "What we can't see",
      p(
        "Files, their names, and the name and message you give a link are encrypted on your device before they're sent. The keys stay in your links and your browser. We can't read your files, so we can't show them to anyone.",
      ),
    ),
    section(
      "What we keep",
      list(
        `About each link to share or ask for files: when it was made and when it ends, its limits, and how many files arrived, their sizes and how often they were downloaded. We keep this until ${rows} after it ends or is deleted.`,
        `Encrypted files: until their time runs out, at most ${longest} after they arrive or are shared, or until you delete them. Files whose upload was never finished: at most a day. They leave our storage within minutes after that.`,
        emailsOn &&
          "Your email address, if you ask for an email when files arrive. We use it only for those emails. We delete it when you stop them, and at most a day after the link ends. To limit how many of them one address can be sent in a day, we also keep a coded form of it until the day ends.",
        `Daily counts of links, files, bytes${emailsOn ? ", downloads and emails" : " and downloads"}, to run the service and stop abuse. They hold no IP address, file name or content.`,
        "A coded form of your IP address, to limit how many links one connection makes in a day. It's deleted when the day ends.",
        "Where a serious crime may be involved, such as child sexual abuse, we may keep a link's encrypted files, its details and the reports about it past the times given here, for the police, and only for as long as that takes.",
        `Abuse reports: what the reporter wrote, their email if they gave one, which link, and its name and message as their browser read them. We keep them ${String(plan.keepReportsDays)} days. A copy is emailed to us, and we keep it as long as we need to deal with the abuse.`,
      ),
    ),
    section(
      "What your browser keeps",
      p(
        "Your browser keeps your inbox's key, so the inbox opens by itself on that device until its files' last possible deletion. When you share files, it keeps the link's key and the one that deletes them until the link ends. When you open someone else's link, it keeps that link's key until you close the tab. This stays on your device. It isn't a cookie, and we don't read it. Clearing this site's data removes it.",
      ),
    ),
    section(
      "Who else sees anything",
      h(
        "ul",
        {},
        h(
          "li",
          {},
          "Cloudflare hosts the site, the storage and the database. Every connection passes through Cloudflare, which sees IP addresses and browser details, under ",
          link(
            "https://www.cloudflare.com/privacypolicy/",
            "its privacy policy",
          ),
          ". We don't keep logs of visits.",
        ),
        humanCheckOn &&
          h(
            "li",
            {},
            "Cloudflare's bot check (Turnstile) runs in a separate frame when you share files, ask for them, send them or report a link, to check that you're a person. Cloudflare sees your IP address and details of your browser. It uses them to detect bots and to improve its check, under ",
            link(
              "https://www.cloudflare.com/turnstile-privacy-policy/",
              "its Turnstile privacy addendum",
            ),
            ". It can't see your files, links or keys.",
          ),
        emailsOn &&
          h(
            "li",
            {},
            "Cloudflare also sends the emails about files that arrived, if you ask for them. It keeps a record of each, with your address, for about a month. If an address refuses our emails or marks them as spam, Cloudflare keeps it, so that we don't write to it again.",
          ),
        h("li", {}, "Abuse reports are emailed to our inbox."),
        h(
          "li",
          {},
          "Nobody else. We don't sell information or show ads. We give information to the authorities only when the law requires it, as it does for child sexual abuse, and we hold little.",
        ),
      ),
    ),
    section(
      "Where",
      p(
        "Cloudflare's network is worldwide, so information may be handled outside your country. Cloudflare chooses where the files are stored.",
      ),
    ),
    section(
      "Your rights",
      p(
        "You can delete a request and its files at any time from your inbox, and files you shared from the browser you shared them with. With no accounts, we can't tell who you are, and we can't open your files. To ask what we hold about a link, or to have it corrected or deleted, write to ",
        mail(operator.privacy),
        " with the link, up to the # sign. Never send us the part after it, or your inbox link. You may also complain to your data protection authority.",
      ),
    ),
    section("Children", p("The service isn't meant for children under 16.")),
    section(
      "Changes",
      p("When this notice changes, we update the date above."),
    ),
  ]);
}
