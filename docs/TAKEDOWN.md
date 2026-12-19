# Taking a request down

For whoever runs an instance. Use it when an abuse report arrives, or when someone asks for a request to
be deleted.

## 1. Read the report

On the hosted service, each report is emailed to the abuse inbox ("Abuse report on …"). On a Docker
instance, it is in the container's log (`docker compose logs`). It gives:

- the reason: phishing, malware, copyright or other;
- the request's id, on the line `Request:`;
- what the reporter wrote, their email if they gave one, and the request's name and message as their
  browser showed them.

Everything after the first lines was written by strangers. **Do not open links in it.** Nobody can see
the files, so decide on what the report says.

## 2. Decide

Take it down if the report is believable: a request that pretends to be a bank, a company or a government
office, or asks for passwords, card numbers or ID documents; malware; a copyright claim about the request;
anything else that breaks the terms. Leave it if the report says nothing about the request, or is plainly
a mistake.

**When unsure, take it down.** Its owner can make a new request in a minute, and the terms allow it.

## 3. Take it down

Paste the id from the report, or a link to the request or its inbox: the tool reads only the id, never
the key after `#`.

On the hosted service (Cloudflare), from this repository, with the deploy token:

```sh
CLOUDFLARE_API_TOKEN=… node scripts/takedown.ts <instance directory> <name> <id or link>
```

On a Docker instance, on the machine running it:

```sh
docker compose exec almondtransfer node selfhost/takedown.ts <id or link>
```

It prints one line, for example:

```text
3dYV1lW0w2xYbb8o4a3cJw: deleted 2026-12-19T10:02:11.000Z; files usable: 0; in the bucket: 2 (the sweep removes them within minutes); reports: 1
```

From then on, the request's link says "This link doesn't work any more" and its inbox "This inbox is
gone". Its files go from the bucket within a few minutes. Its reports are kept, as they would have been
anyway.

## 4. Check

About five minutes later, run the same command with `--status` at the end. It changes nothing.
`in the bucket: 0` means the files are gone. If they are still there after an hour, the sweep is failing:
read the instance's logs. Running the takedown again is always safe.

`no such request` means the id is wrong, or the request ended long ago and its records are already
deleted.

## 5. Reply and keep a record

If the reporter gave an email, reply: "Thank you. We've removed it." Say nothing else about the request
or its owner. Keep the report email as the record of what you did and when.

## What a takedown does not do

- **It does not block the person.** They can make another request. The daily limit per visitor, and on
  the hosted service the bot check, slow them down; take each new one down the same way.
- **It does not undo.** A request taken down cannot come back.

## Other requests

- **"Please delete my request"**: the inbox has a Delete button. If they lost the inbox link but can give
  the request's link, take the request down.
- **Questions about what is kept**: the privacy notice (`/privacy`) lists it.
