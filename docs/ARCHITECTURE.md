# Architecture

## Components

| component | hosted at almondtransfer.app | self-hosted |
|---|---|---|
| Web app | static HTML, CSS and TypeScript | same build, served by anything |
| API | Cloudflare Worker at `/api/*` | the same code on Node, which also serves the web app (`packages/server/src/main.ts`) |
| Metadata | Cloudflare D1 (SQLite) | a SQLite file |
| Ciphertext | Cloudflare R2, private bucket | **any S3-compatible bucket** (AWS S3, Garage, Backblaze B2, R2…) |
| Abuse controls | Turnstile + Cloudflare rate limits | per-visitor limits in the server; Turnstile if its settings are given (D54) |

**Write the API against two small interfaces — storage (presign and multipart over the S3 API) and
metadata (SQL) — so the same code runs on Workers and on Node.** A web framework that runs on both is the
instance's recommendation to make; it is a new dependency, so ask (CLAUDE.md §3).

R2 charges no egress, which matters for a free service serving 5 GB downloads.

**The app runs fully on its own.** Its limits and usage records go through the small interfaces in
"Usage, limits and safeguards", so whoever runs an instance changes them in one place.

## Links and capabilities

- `requestId`: 128 random bits, base64url. Appears in both links.
- **Request link**: `https://almondtransfer.app/r/<requestId>#<linkKey>` (FORMAT.md §2).
  The uploader's browser fetches the public key and the sealed request card from the API, and checks the
  key by opening the card (FORMAT.md §3). A substituted key is detected **by the uploader**. Fragments
  never reach the server.
- **Private link**: `https://almondtransfer.app/o/<requestId>#<secret>`
  `secret` is 32 random bytes. Everything the requester needs is derived from it with HKDF and fixed
  labels: the age identity (the private key) and the owner token. The exact derivation is in FORMAT.md.
  **On load, strip the fragment with `history.replaceState`**, because fragments stay in browser history.
- **No key on the server** (D11): an age hybrid identity is 32 bytes, so the private link carries
  everything. It opens the files on any device with no key file, and the server holds nothing that can
  open a file, sealed or not.
- **Browser memory of requests**: the requester's browser keeps each inbox's secret in `localStorage` (D37),
  so "Your files" opens without the link on that device. Private and incognito windows forget it on close;
  say so. L5 is what keeps this safe. The sharer's browser keeps a share's secret and manage token the
  same way; only that browser can delete a share early.
- **Owner token**: derived from `secret` (FORMAT.md). The server stores `SHA-256(ownerToken)` at creation
  and requires `ownerToken` to list, download, stop or delete. One token, because the same person holds
  every one of these rights; a separate download token would add code and no protection.
- **Share link** (D71; FORMAT.md §1b): `https://almondtransfer.app/s/<requestId>#<secret>`. A share is a
  request whose files come from the browser that made it, so its link holds the secret and opens them.
  Its **manage token** is 32 separate random bytes, stored as a SHA-256: it adds files, finishes, removes
  and deletes. The link does not hold it, so whoever has the link can open the files and change nothing.
- Tokens travel in request **bodies or headers**, never in URLs.

## Data model

The tables are in `packages/server/migrations/`; in short:

```
requests(id PK, created_at,
         expires_at,               -- when the link stops taking files
         keep_for INT,             -- how long each file is kept after it arrives, in ms (D32)
         closed_at, deleted_at,
         recipient TEXT,           -- the age1pq1… public key (FORMAT.md §1)
         owner_token_hash BLOB,
         manage_token_hash BLOB,   -- a share's (D71); NULL for a request
         sealed_note BLOB,         -- name and message, encrypted; the key is only in the request link (D6)
         max_bytes INT, max_files INT, downloads_per_file INT,   -- chosen by the requester (D16); 0 downloads: no limit
         files_started INT,        -- every file ever started on it, given up or not; kept by a trigger (D68)
         takedown_at, kept_at,     -- D73; when it is due to come down; when the operator chose to keep it
         held_until, notified_at,  -- D73; locked for the police until then; the day they were told
         last_event)
files(id PK, request_id FK, created_at,
      delivery_id TEXT,         -- the sender's random id for files sent together (D32)
      arrived_at, expires_at,   -- set when the upload completes: expires_at = arrived_at + keep_for
      size INT,                 -- the file's own bytes, as declared; counted against max_bytes (D25)
      body_size INT,            -- the encrypted body: computed from size, checked in the bucket
      part_size INT, part_count INT, upload_id TEXT, upload_token_hash BLOB,
      state TEXT,               -- uploading | complete | aborted | deleted
      active_at,                -- when it was started, or its sender last asked for part URLs (D68)
      card BLOB,                -- name, folder, type and size, sealed to the requester (FORMAT.md §4)
      downloads_left INT,       -- with no limit (D71), counts down from 0
      last_event,
      drained_at,               -- when its last download URL was issued (D46)
      gone_at,                  -- when the bucket stopped holding anything of it (D46)
      held INT)                 -- D73; a locked request's file: 0 still under files/, 1 moved to held/
usage(id PK, at, type TEXT, request_id, bytes INT)          -- D19; raw events kept 30 days
usage_daily(day, type TEXT, count INT, bytes INT)           -- D19, D47; totals per UTC day, kept by a trigger
gauges(name PK, value INT)                                  -- D47, D68; 'stored_bytes' and 'uploading_bytes',
                                                            -- kept by triggers on files
alerts(day, name, level)                                    -- D47; each safeguard alert sent, once a day
reports(id PK, at, request_id, reason TEXT,                 -- D41; abuse reports
        details, email,                                     -- what the reporter wrote; email optional
        name, message)                                      -- the request's, as the reporter's browser read them
notices(request_id PK, email, token,                        -- D75; whom to email when files arrive
        confirmed_at, pending_since, failures INT)
emails_daily(day PK, sent INT)                              -- D75; emails to owners, a UTC day
```

Counts and totals per request are computed from `files`, inside the statement that adds a file, so two
senders at once cannot both pass a limit.

- File name, folder, type and size travel in each file's card, sealed to the requester (FORMAT.md §4),
  not in a column.
- **Files sent together** share a `delivery_id` that the sender's browser makes at random. It only groups
  files on the requester's page; the server could regroup files, as it sees timing anyway.
- **The request's name and message are shown to uploaders**, so they cannot be encrypted to the
  requester's key. They are stored encrypted in `sealed_note`, and the key travels only in the request link's
  fragment, so the server never reads them (DECISIONS D6), unless someone with the link reports the
  request: the reporter's browser then sends them with the report (D41).

## API

`packages/server/src/api.ts`, on web-standard `Request` and `Response`; the replies' types are in
`replies.ts`. Binary values travel as base64url text.

```
The requester
POST /api/requests                {recipient, ownerTokenHash, sealedNote, expiresIn, maxBytes, maxFiles,
                                   downloadsPerFile} -> {requestId, expiresAt, emails}
POST /api/requests/:id/email      {ownerToken, email} -> {confirmed}   (D75)
POST /api/requests/:id/list       {ownerToken} -> {expiresAt, closed, files[{fileId, deliveryId, arrivedAt,
                                   expiresAt, bodySize, card, downloads, downloadsLeft}], share}
                                   (only files still kept; downloadsLeft null: no limit)
POST /api/files/:fileId/download  {ownerToken} -> {url, bodySize, downloadsLeft}
POST /api/requests/:id/close      {ownerToken} -> {ok}
POST /api/requests/:id/remove     {ownerToken, fileIds[]} -> {ok}   (some files; any time; repeatable)
POST /api/requests/:id/delete     {ownerToken} -> {ok}        (any time, even after expiry; repeatable)

A sender
GET  /api/requests/:id            -> {format, recipient, sealedNote, expiresAt, open, share, limits, filesLeft,
                                   bytesLeft}
POST /api/requests/:id/files      {size, deliveryId} -> {fileId, uploadToken, partSize, partCount, bodySize,
                                   partUrlsPerCall, partUrlSeconds}
POST /api/files/:fileId/parts     {uploadToken, first, count} -> {urls[]}   (at most 20 at a time)
POST /api/files/:fileId/complete  {uploadToken, etags[], card} -> {ok}
POST /api/files/:fileId/abort     {uploadToken} -> {ok}       (frees the file's place)

A sharer (D71): the calls above, with manageToken where they differ, and two of its own
POST /api/shares                  {recipient, ownerTokenHash, manageTokenHash, sealedNote, expiresIn,
                                   downloadsPerFile} -> {requestId, expiresAt}
POST /api/requests/:id/files      {size, deliveryId, manageToken}
POST /api/requests/:id/finish     {manageToken} -> {expiresAt}    (starts its time; repeatable)
POST /api/requests/:id/remove     {manageToken, fileIds[]}
POST /api/requests/:id/delete     {manageToken}

Anyone
POST /api/requests/:id/report     {reason, details, email, name, message} -> {ok}   (D41)
POST /api/requests/:id/email/answer  {token, on} -> {ok}      (from an email's link; D75)
```

- Every limit is checked here, not only in the UI (L7). The requester's choices must be values from
  PRODUCT.md's lists; anything else is refused, not clamped. Bodies must have exactly the listed fields
  and at most 64 KiB.
- A refusal is an HTTP status and a short code, `{error: "too-many-files"}`, which the app turns into a
  sentence: `bad-request`, `forbidden`, `not-found`, `expired` (410), `closed`, `too-many-files`,
  `too-large`, `not-uploading`, `upload-incomplete`, `size-mismatch`, `no-downloads-left`,
  `request-too-large`, `too-many-reports`, `sharing-off`, `nothing-shared`, `emails-off`, `bad-email`,
  `too-many-emails`, `emails-busy`, `email-failed`, `storage-unavailable`, `server-error`.
- **A share takes changes from its manage token only** (D71): the token its link gives lists and downloads,
  and is refused for the rest, never read in the other's place. A request takes no manage token. A share
  is finished, not closed: finishing needs a file that has arrived.
- **A report** names a request that exists or existed (deleted ones too); made-up ids are refused. Each
  request takes at most 50 reports. Each text field has a byte limit; the email, if given, must look like
  one. What happened must be at least 15 characters, after trimming (D50). No key is ever part of a
  report: the reporter's browser refuses inbox links, and reads a request's name and message from its
  link itself. Once stored, each report is emailed whole to the operator through the safeguards' alert
  channel, at most 50 a day, then one note that more are waiting (`report-mail.ts`, D50). Reports of child
  sexual abuse are counted apart in both limits (D73).
- **The upload token** is made by the server for each file and stored as its SHA-256. A file's id
  appears in URL paths, and so in logs; the token does not, so only the sender who started a file can add
  parts to it, complete it or abort it.
- **A closed request takes no more files**, including uploads already under way.
- **A request starts at most 100 files more than it allows** (D68), counting those that failed or were
  given up. One sender could otherwise start and give up files without end.
- **The bot check** (D43, D54; `packages/server/src/human.ts`): on an instance with it, creating a
  request, the first file of a delivery to a request, and a report carry `check`, a Turnstile token,
  which the server checks with siteverify after the body's other checks and before anything is written.
  A passing reply must name the check page's hostname (`TURNSTILE_HOSTNAME`). Siteverify is sent the
  secret and the token only, no address. Refusals: `human-check-failed` (403), and
  `human-check-unavailable` (503) when siteverify cannot answer or refuses the instance's secret. Later
  files of the same delivery need no token: a token works once, and the request's own limits bound them.
  An instance without the check refuses a `check` field, so pages and a server set up differently fail
  at once. A share is checked when it is made; its files need the manage token, so they need no token.

## Upload path

- **Fixed part size**, for example 16 MiB, cut at byte offsets of the whole ciphertext stream, header
  included. Uniform except the last part (an R2 requirement; R2's minimum part is 5 MiB). Parts do not
  align to the 64 KiB + 16-byte chunks: the age header (1,627 bytes for one hybrid recipient, measured)
  and the 16-byte payload nonce come first. Downloads decrypt in order, so alignment would buy nothing.
- Encrypt one part into a bounded buffer, upload it with a normal `fetch` PUT, reuse the buffer. Memory
  stays near one part regardless of file size (L4). **No streaming request bodies** — Chromium only.
- **The sender declares the file's size; the server computes the body's size** from it (`bodySize` in
  `packages/crypto/src/format.ts`, from age.md "Payload" and the fixed header of one hybrid recipient,
  tested against real bodies from typage and the `age` CLI). Limits count the file's own bytes, so "5 GB"
  means 5 GB of the sender's files (D25).
- **Each part URL is signed with its exact `Content-Length`**, so the bucket refuses a part of any other
  size, and on completion the server checks the whole object's size. Nobody can store more than they
  declared.
- Part URLs come at most 20 at a time and work for 15 minutes, never past the time the link stops.
  Resume after a dropped connection can come after v1.
- **Retries** (`packages/client`): each part is tried up to 3 times, 1 and 3 seconds apart, after a
  network error, a 5xx or a 403 (an expired URL), each time with a fresh URL. URLs are renewed once half
  their lifetime has passed, so a slow sender never uses one that has expired. If a part still fails, the
  sender's app aborts the file, which frees its place.
- **Completing a file** asks the bucket to join the parts, then looks at the object itself: a bucket asked
  twice, as after an answer lost on its way back, says it knows no such upload, though the first time
  worked. A file two calls complete at once is kept. **Giving a file up** marks it first, then removes what
  the bucket holds of it, joined or not (D68).
- **Bucket CORS** (`corsConfiguration` in `packages/server/src/setup.ts`) allows the app's origin with
  PUT, GET and HEAD and the `range` request header, and **exposes `ETag`** (multipart completion needs
  it) and `Content-Range` (ranged downloads need it), cached for an hour. Nothing else (D28). **Only a
  browser shows it works**: Node reads every header. `tests/browser/transfer.spec.ts` sends a file through
  the app's server and a Garage bucket in Chromium, Firefox and WebKit, and checks a second bucket whose
  rule hides `ETag` to show the test can tell the difference. On a deployed instance,
  `tests/deployed/transfer.spec.ts` checks its real bucket the same way, and shows the rule refusing a
  page from another origin.
- **The app's page allows the bucket in its CSP**, and nothing else: the build writes the bucket's origin
  into `connect-src` (`packages/web/build.ts`; "The pages").

## Download path

Short-lived presigned GET, ranged requests, decrypt as bytes arrive, write to disk. How the bytes reach
disk differs by browser — see `BROWSERS.md`.

**Honest limit:** a presigned URL can be fetched more than once until it expires. The download count
limits how many URLs are issued, not how many times bytes are read. Keep URL lifetimes to minutes.

## The pages

- **One page, twelve screens**, chosen from the address by `packages/web/src/main.ts`: `/` (share) and
  `/ask`, the first page's two tabs (D71); `/r/<id>` (send), `/o/<id>` (inbox), `/s/<id>` (shared files),
  `/m/<id>` (your shared files, on the browser that shared them), `/e/<id>` (turning emails on or off,
  D75); `/how`, `/faq` (questions), `/report`
  (report abuse), and `/terms` and `/privacy` on an instance that names its operator (D56). TypeScript and plain DOM, no framework (D34). Both servers
  answer these and nothing else unknown (`packages/server/src/pages.ts`): `/ask`, `/how`, `/faq`, `/terms`
  and `/privacy` from their own file when the deploy drew one (D67), and every other page from `app.html`,
  the page with nothing drawn; on Workers, they run the Worker, which fetches the file from the static
  assets. `/` is `index.html`.
- **Nothing is parsed as HTML.** Names and messages come from strangers, so every text is set as text.
  ESLint refuses HTML and code sinks in `packages/*/src`, and the page's policy refuses them in the
  browser (Trusted Types).
- **The page's policy** (CSP, in its meta tag): `default-src 'none'`; the one script and the one set of
  styles inside the page, each allowed by its SHA-384 hash and nothing else (D49); fonts and images from
  its own origin; `connect-src` its own origin and the bucket's; no `<base>`, no form posts, no
  plugins; Trusted Types required, with no policy allowed. `frame-ancestors 'none'` is a header.
- **Built per instance**: `packages/web/build.ts` writes the bucket's origin (`BUCKET_ORIGIN`, else
  `S3_ENDPOINT`'s) into the policy, and the hashes into the page. `scripts/deploy.ts` builds with the
  instance's endpoint; the browser tests build with their Garage's.
- **Caching** (D38, D49): the pages are asked for again each time, with `no-transform`, so no proxy adds
  anything to them (Cloudflare otherwise adds its analytics script); unchanged, they are answered "not
  modified". The script and styles are inside the page, so a page and its code always come from the same
  release, even in the seconds after a deploy when Cloudflare's locations hold different versions.
- **Headers** (`packages/web/_headers`; the Node server sets the same): `nosniff`, no referrer,
  `frame-ancestors 'none'`, `Cross-Origin-Opener-Policy: same-origin`, a `Permissions-Policy` that turns
  off camera, microphone, location, payment and USB, and HSTS.
- **Search engines and AI tools** (D59, D67): `scripts/deploy.ts` draws the pages anyone may land on
  (the first page's two tabs, How it works, the FAQ, and the terms and privacy notice on an instance that names its
  operator) into their own files, in Chromium (`packages/web/prerender.ts`), so a reader that runs no
  script finds the words a browser shows; the script draws the page again as it starts. Each drawn page
  has its own title, description, address (`canonical`) and link preview (`og-image.png`), and the home
  page describes the app in schema.org data (`application/ld+json`, which no browser runs, so the policy
  needs no hash for it). A link's page and Report abuse are `app.html`: nothing drawn, so a request's
  or a share's name or message is never in a file. The deploy also writes `robots.txt` (everything may be read, with
  Content Signals saying so for search, AI answers and AI training), `sitemap.xml`, and `llms.txt` (a
  plain summary for AI tools, linking the design documents), each with the instance's address. A request
  link's or an inbox link's page is sent with `X-Robots-Tag: noindex`, by the Worker and by the Node
  server, so a link posted in public is not listed with what its page shows. The image draws nothing and
  has none of these files: it does not know its address when it is built.
- **Icons**: `favicon.svg`, and, drawn from it by `scripts/images.ts` and committed in
  `packages/web/images/`, `favicon.ico` (16, 32 and 48 pixels), `apple-touch-icon.png`, the icons
  `site.webmanifest` names, and the link preview. The manifest says `display: browser`: an iPhone keeps
  a home-screen app's storage apart from Safari's, which would separate a requester from their inbox.
- **security.txt** (RFC 9116; D65): an instance that names who runs it gets `/.well-known/security.txt`,
  written by `scripts/deploy.ts` (`writeSecurityTxt` in `build.ts`). It points to the repository's private
  reporting, as `SECURITY.md` does, and expires 364 days after the deploy. The image has none. It and
  the other text files are sent as `text/plain; charset=utf-8` by a rule in `_headers`: Workers leave the
  charset out, though `wrangler dev` adds it.
- **The bot check** (D43, D54): Cloudflare Turnstile on a page of its own (`packages/web/check.html`,
  `src/check.ts`), built into `dist-check/` and served from another origin, never the app's. The app's
  page allows that one origin in `frame-src` (`'none'` without the check) and frames it, sandboxed
  (scripts, its own origin, and new tabs for Cloudflare's privacy and help links; no forms, downloads or
  navigation of the app's page), with no referrer. The frame starts at the first click or key press on
  the pages that ask, send or report, and stays out of sight unless Cloudflare wants a click
  (`appearance: interaction-only`); then it shows as a card. It sends each token to the app's origin
  only, and the app reads messages only from that frame at that origin (`src/human.ts`). The check page's
  policy is a header (`dist-check/_headers`): its own script by hash and Cloudflare's script origin,
  Cloudflare's frames, and `frame-ancestors` the app's origin only.
- **What the browser keeps** (D37): the requester's inbox secret in `localStorage`, so the inbox opens on
  that browser without its link (with a password, the root made from both, so it opens without the password
  too; D53), which is why L5 allows no other script on the origin; a sender's link
  key in `sessionStorage`, for a reload. Fragments are removed from the address bar and history on load.
- **Saving**: straight to a chosen file where the browser has a save dialog for pages, else through the
  browser's own storage (`packages/web/src/save.ts`; `BROWSERS.md`; D36).
- **Several files download as one .zip**, written as they are decrypted, with their folders
  (`packages/client/src/zip.ts`; D33). Names are made safe and unique first (`packages/web/src/names.ts`).
- **What this cannot stop**: whoever controls the server can serve different code (THREAT-MODEL.md,
  "Limits"). Anyone can run a changed copy of the open-source code on their own server; it is not
  almondtransfer.app.

## Expiry and deletion

- **Two clocks from one choice** (D32): the link stops taking files at the request's `expires_at`, and
  each file is kept for the same time after it arrives. So a request lives at most twice the choice, and
  each file at most the choice.
- **A share has one clock** (D71). Its files have a day to arrive; finishing it then starts the time chosen,
  for the link and every file together. One that is never finished goes when that day ends.
- **The API refuses at once.** After the link stops, a request accepts no file; after a file's own
  expiry it is not listed and no download URL is issued for it. A download URL lives at most 5 minutes
  and never past its file's expiry.
- **The sweep** (`packages/server/src/sweep.ts`, D46) runs every minute: a cron trigger on Workers, a
  timer on Node. It marks as deleted the files past their time, and those with no downloads left six
  hours after their last download began, so that download can finish; marks as aborted the uploads of
  links that have stopped taking files, and those whose sender has not asked for part URLs in an hour
  (D68: a closed tab would otherwise keep its place until the link stopped); clears a request's sealed name and message once its link has
  stopped, as nothing reads them after; then removes from the bucket a batch of what is marked (15 files
  a run on Workers, within the free plan's 50 subrequests). Every step can be repeated, and a file the
  bucket refuses is tried again the next run.
- **Deleting** marks the files at once, which ends all access, and removes up to 10 of them from the
  bucket before answering; the sweep removes the rest within minutes.
- **A takedown** (D57; TAKEDOWN.md) is the same delete, by the operator, without the owner's token:
  `scripts/takedown.ts` (through Cloudflare's D1 API) or `selfhost/takedown.ts` (inside the container)
  runs `packages/server/src/takedown.ts`'s statements on the database, and the sweep empties the bucket.
  The API has no admin route.
- **A request can be locked, its files kept for the police** (`takedown.ts`, `held.ts`; D73). It is marked
  deleted, so the API answers as for any deleted request, but its files, name and message stay. Each file's
  `expires_at` becomes the request's `held_until`, so the sweep deletes it then as it would any other. Until
  then the sweep moves its files, one a run, to `held/` with an S3 copy, checks the size and only then
  removes the first: the bucket's own rule deletes what is under `files/` after 7 days, and no download URL
  is ever signed for `held/`. A lock lasts 30 days, or 21 days after the day the operator records telling
  the police, or to the day they give. Its rows and reports are kept as long.
- **It emails owners** whose files have arrived, and deletes the addresses of links that have ended
  ("Emails when files arrive").
- Each of the sweep's statements reads through an index, never a whole table, as D1 counts rows read
  (`packages/server/test/sweep.test.ts`).
- **Bucket lifecycle rules** are the backstop if the job fails: delete objects under `files/` after
  7 days (a file sent to an inbox may start up to 3 days in and is then kept 3 days, and a shared one has a
  day to arrive and is then kept 5, plus one; `packages/server/test/shares.test.ts` checks it); abort incomplete
  multipart uploads after 1 day. On R2 they replace its default rule, which aborts uploads after 7 days;
  R2 deletes within a day of the age.
- **Purging**: a request's rows go 30 days after it is deleted or ends (its link's time plus its files'),
  reports after 180 days, and raw usage records after 30 days, once added to the daily totals. The
  values are in the plan.

## R2 setup for the hosted service — the operator does this, guided by the instance

1. Create the bucket. The location hint is the operator's choice; the product makes no residency claim.
2. Set the CORS policy above, then verify from a real browser that `ETag` is readable.
3. Set the lifecycle rules above.
4. Create an API token with Object Read & Write **scoped to this bucket only**, stored as Worker secrets
   and used to presign against the S3 endpoint `https://<account-id>.r2.cloudflarestorage.com`.
5. **No public bucket access and no `r2.dev` URL.** Presigned URLs work only on the S3 endpoint, not on
   custom domains (R2 docs, "Presigned URLs", checked 2026-12-17).
6. Turn on a cost alert for the Cloudflare account.

## Self-hosting

**One image runs everything** (D52; `Dockerfile`, instructions in `docs/SELF-HOSTING.md`). `selfhost/start.ts`
starts, as the unprivileged `node` user:

- **Garage** (pinned by digest), the storage, listening on the container's loopback only. On first start it
  makes Garage's secret and admin token, then a one-node layout, the app's key (read and write on its
  bucket only) and the bucket, and sets the bucket's CORS rule and lifecycle rules with a key made for
  that and deleted after (`selfhost/setup.ts`). Each step is skipped when already done. Garage logs only
  warnings: its request log would hold visitors' addresses.
- **Caddy** (pinned by digest), HTTPS with certificates it gets and renews itself, for two sites: the app
  at `https://DOMAIN` and its files at `https://files.DOMAIN`, a separate origin so that nothing served
  from the bucket runs beside the keys (L5). The files site adds `Content-Security-Policy: default-src
  'none'; sandbox` and `nosniff`. Caddy replaces any X-Forwarded-For it is sent, so `TRUST_PROXY=1`
  counts real visitors.
- **The app** (`packages/server/src/main.ts`) on `127.0.0.1:8080`, reached only through Caddy. It talks to
  Garage directly and signs part and download URLs for the files site (`S3_PUBLIC_ENDPOINT`;
  `publicEndpoint` in `storage.ts`), which passes the Host header on.

If any of the three stops, the container stops and Docker starts it again. Everything kept is in `/data`.
The image's pages (`index.html` and `app.html`) are built with the placeholder bucket address
`https://bucket.invalid`; at start the real address replaces it in each page's policy, the only change,
and the script's hash is unchanged. With
`S3_ENDPOINT` and the other `S3_*` settings, it uses that bucket instead and runs no Garage; the bucket's
rules are then its operator's to set (`node selfhost/setup.ts bucket` when its keys may).
**The image has no bot check** (D54): it would need a Turnstile account and a third hostname. Its
per-visitor limits and safeguards still apply.

**Tests.** `pnpm test:compose` (`scripts/test-compose.ts`) builds the image from the checkout
and runs it with `selfhost/compose.test.yaml` at `https://localhost:8443` and `https://localhost:8444`,
with Caddy's local certificate authority. It runs `pnpm test:deployed` against it in three browsers, and
checks a forged X-Forwarded-For, a restart, the app key's limits, a stopped Garage and the bucket-elsewhere
setting. A transfer through a bucket elsewhere is not tested there.

**Publishing** (D66). `.github/workflows/image.yml` builds the image for amd64 and arm64 on every push, in
a job that runs only `docker build`, and tests those bytes with `pnpm test:compose`
(`COMPOSE_TEST_IMAGE=loaded`). On a version tag (`v1.2.3`) on a commit of `main`, a third job pushes them
to `ghcr.io/almondtransfer/almondtransfer-lite` as `1.2.3`, `1.2` and `1`, with a signed record of the
build (GitHub's artifact attestations). Only that job may write packages, and it runs no code of the
project's. Each architecture's image is pushed first under its own tag, `1.2.3-amd64` and `1.2.3-arm64`,
and the version's tags name those two. A push that fails is tried up to five times. The package page lists them as separate versions, but deleting
either one breaks the download on that architecture. Only versions with no tag are safe to delete.

**Without Docker**, the Node server runs on its own (`main.ts` lists its settings): build the pages with
the bucket's origin (`BUCKET_ORIGIN=… pnpm build`, "The pages"; with the bot check also `CHECK_ORIGIN`,
`APP_ORIGIN` and `TURNSTILE_SITE_KEY`, which build `dist-check/`), and give the bucket the rules in
`packages/server/src/setup.ts`. Behind a reverse proxy, `TRUST_PROXY=1` makes the per-visitor limits count
the last address in X-Forwarded-For, the one that proxy wrote, instead of the proxy's own (D69); `PLAN` sets the instance's own per-visitor
limits and safeguards (`planWith` in `packages/server/src/plan.ts`). The gate runs the storage and API
tests against a throwaway Garage server (`scripts/garage.ts`), locally and in CI (D27).

## Hosted infrastructure

- **Terraform** (OpenTofu works too; `infra/`) manages the long-lived Cloudflare resources: the bucket
  with its CORS rule and lifecycle rules, the D1 database, and for a private instance its Cloudflare
  Access application (below). The bucket and the database refuse to be destroyed by Terraform.
- **Wrangler** (`wrangler.jsonc`, through `scripts/deploy.ts`) deploys the Worker with the built pages
  as static assets, applies the D1 migrations, and uploads the Worker's secrets with a deploy. The
  Worker's hostname is a Workers Custom Domain, which comes with the deploy: its DNS record and
  certificate belong to Wrangler, not Terraform.
- **The bot check's page** (D54) is a second Worker, `<name>-check`, with that page and its headers as
  static assets and no code, on its own Custom Domain (`check_hostname`), deployed before the app.
  `wrangler.check.json` is written by `scripts/deploy.ts`. The Turnstile widget is made in the dashboard
  (managed mode, the check hostname only), so its secret never enters Terraform's state; the sitekey goes
  in `<name>.tfvars.json` and the secret in the secrets file. **Staging runs on Cloudflare's test keys**,
  which automated browsers pass: Cloudflare does not support automated browsers on real keys. Its test
  secret passes any token (seen 2026-12-18), so staging has no bot check in effect, and is private. A real key's
  replies never name example.com, so production set up with the test secret by mistake refuses every
  token instead of taking any.
- **Terms and privacy notice** (D56): with `operator` in `<name>.tfvars.json` (`name`, `law`,
  `privacy` and `abuse`, the last two email addresses), `scripts/deploy.ts` builds the pages with
  `/terms` and `/privacy`, which name them, and links them from every page's footer. Their words describe
  an instance deployed this way, on Cloudflare, so an instance without `operator`, and the Docker image,
  shows neither. `operator` needs `alert_from` and `alert_to`, as the notice says reports are emailed.
- **A private instance** (D55; staging): with `private_to` in `<name>.tfvars.json`, Cloudflare Access
  stands in front of the app's hostname and lets in only the email addresses named, by a code sent to
  them, and one Access service token, for the deployed tests. The token is made outside Terraform, so its
  secret stays out of the state; its ID goes in `private_to`. The check page stays public: it is a static
  page that only the app's origin may frame.
- No resource is managed by both.
- **No secret is in Terraform's state.** The bucket credentials the Worker presigns with are made in the
  dashboard and uploaded as Worker secrets; Cloudflare keeps them. They must be an R2 "Object Read &
  Write" token for the instance's bucket only, made on R2's own token page: keys made from an API token
  with an R2 permission reach every bucket in the account. `scripts/deploy.ts` refuses keys that can see
  another bucket. A copy is needed only to run the deployed tests below.
- **The hosted instance's own values live outside this repository**: `<name>.tfvars.json` (account,
  name, hostname) and Terraform's state `<name>.tfstate`, in one private directory:

  ```sh
  terraform -chdir=infra init -backend-config="path=<dir>/<name>.tfstate"
  terraform -chdir=infra plan -var-file="<dir>/<name>.tfvars.json"
  node scripts/deploy.ts <dir> <name> --dry-run     # builds and checks, changes nothing
  ```

  `scripts/deploy.ts` writes `wrangler.instance.json` (ignored by git) from `wrangler.jsonc`, those
  values and Terraform's outputs.
- **After every deploy, the deployed path is tested with the passing case**, in real browsers:
  `pnpm test:deployed` (Chromium, Firefox, WebKit) sends a file through the instance and its bucket,
  checks the bucket's CORS rule and that the pages, the check page and the bucket take post-quantum key
  exchange in TLS (C12, D61); then `pnpm test:deployed:limits` calls the API directly over each limit
  and each per-visitor rate, without a browser (C5, D58). `pnpm test:deployed:expiry` (ten minutes) checks
  that nothing is accepted or issued after a request's time and that download URLs end, and
  `pnpm test:deployed:large` sends 5 GiB in Chromium at flat memory, when what they test changes. They
  need `DEPLOYED_ORIGIN`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and
  `S3_SECRET_ACCESS_KEY` in the environment, and for the bot check `DEPLOYED_CHECK_ORIGIN`, with
  `DEPLOYED_CHECK_TOKEN` (Cloudflare's test token) on an instance on the test keys, and for a private
  instance `DEPLOYED_ACCESS_ID` and `DEPLOYED_ACCESS_SECRET`, the service token, which the tests send to
  the instance's origin only. Playwright serves the test page at the instance's origin inside the browser,
  so nothing is added to the instance. With real keys, the check's passing case is shown by a person,
  once after each deploy that changes it.
- **Only the instance's own hostname**: no `workers.dev` or preview addresses, and Cloudflare keeps no
  request logs for the Worker (`observability` off).
- **The pages are served without running code**; only `/api/*` and the app's page addresses (`/r/*`,
  `/o/*`, `/how`) run the Worker. Their headers are in
  `packages/web/_headers`, the same ones the Node server sets.
- **Tested before it is deployed**: the gate runs the Worker on the Workers runtime from the same
  `wrangler.jsonc` (wrangler's test harness, with D1 on the machine and Garage for storage), and runs
  the API tests on node:sqlite and again on D1.
- Every change to live infrastructure is shown as a plan first and applied only after an explicit yes for
  that run (CLAUDE.md §3).

## Usage, limits and safeguards (D19)

Cost control and the operator's numbers come from three small pieces.

- **One plan object holds every limit**: sizes, counts, expiry choices, downloads, URL lifetimes
  (`packages/server/src/plan.ts`). The API is given the plan and hard-codes no limit anywhere else. The
  app has one plan, with the limits in PRODUCT.md; a self-hoster can pass another. L7 stays in one place.
- **Usage events.** The API records each action that costs money, in the same database transaction as
  the action, and only if the action happened: the row an action changes takes the event's id, and the
  usage record is written only where that id matches (D25). The events: request created, upload started
  (declared bytes), upload completed (stored bytes), download issued (bytes), bytes deleted. An event
  holds its type, time, request id and bytes. **Never an IP address, token, key, file name or anything
  from inside a file** (C8). Raw events are kept 30 days, then only the daily totals. `usageTotals` in
  `packages/server/src/usage.ts` reads them.
- **Safeguards: service-wide thresholds** on bytes stored, new bytes per day, downloads issued per day
  and requests created per day (shares count as requests), checked before each costly action (`packages/server/src/safeguards.ts`,
  D47). They read two small things kept by database triggers, so a check never sums the tables: the
  bytes stored now, and today's totals. New bytes a day are those that arrived today and those of the
  uploads under way; one given up no longer counts (D68):
  - at 80% of any threshold, alert the operator;
  - at 100%, refuse new requests and uploads with one plain sentence, such as "Almond Transfer Lite is
    busy today. Please try again tomorrow." Downloads and deletion keep working.

  The operator sets the values in the plan: 200 GB stored, 100 GB new a day, 2,000 requests a day,
  10,000 downloads a day for almondtransfer.app. Each alert is sent once a day per safeguard and level,
  by email through Cloudflare's email-sending binding to the operator's address only (given at deploy,
  outside this repository), or written to the log where there is none. An alert names the safeguard and
  how full it is, nothing about a request or a person. Actions at the same moment can each pass, so a
  threshold can be passed by what was already under way. Cloudflare's own cost alert stays as the
  outer backstop.
- **Per-visitor limits** (`packages/server/src/rate.ts`, D48), on top of each request's own limits and
  the safeguards: at most 600 API calls, 10 new requests, 120 files started and 5 reports a minute from
  one address (an IPv6 address counts as its /64, D69), counted by Cloudflare's rate-limiting binding (approximate, per location; in memory on
  Node), and 20 new requests a day (D8), counted in the database under an HMAC of the address keyed by
  a salt made each day. The sweep deletes each day's salt and counts once the day is over. Past a limit,
  the API answers 429 with one plain sentence.
- **The operator's view** is a small report of the daily totals, run by the operator (a script or an
  endpoint that needs an operator token). No third-party analytics and nothing on the app's pages (L5).

## Emails when files arrive

Optional, per request and per instance (D75; `packages/server/src/notices.ts`, `mail.ts`).

- **Asking**: the links page calls `POST /api/requests/:id/email` with the owner token. The address is
  stored unconfirmed and a first email sent; if that fails, the address is deleted. A share is refused:
  everyone with its link has its owner token.
- **Confirming**: the email's link is `/e/<id>#<token>`, and `/e/<id>#stop.<token>` stops the emails. The
  page removes the token from the address bar and calls the API only when its button is pressed.
- **Telling**: the statement that completes a file marks its request as having something to tell, if the
  address is confirmed. The sweep sends the email once no file has arrived for a minute and none is on its
  way, or after 30 minutes; it claims the row first, so two runs send one email. An email that fails is
  tried again every ten minutes, and the address is dropped after six failures in a row.
- **Limits** (`plan.ts`; D79): 10 first emails a day from one visitor, and 2 to one mailbox that nobody has
  confirmed, counted under the day's HMAC as in D48. Capitals, dots and what follows a "+" do not make
  another mailbox. Confirming takes that email off the mailbox's count. 100 emails a day in all, of which
  first emails use at most half. What is over waits for the next day. The operator is alerted at 80% and at
  the limit.
- **Sending**: on Workers, through a second email binding (`MAIL`), which may write to anyone but only from
  `notify_from` in `<name>.tfvars.json`; the alerts' binding still reaches the operator only. The domain of
  that address must be set up in Cloudflare's Email Sending. On Node, `MAIL_URL`, `MAIL_KEY` and `MAIL_FROM`
  name a service that takes a POST of JSON. The links in the emails use the instance's own address from its
  settings, never the request's `Host`.
- **Its words** on the questions, How it works and the privacy notice are built in only with `notify_from`;
  the form itself is shown when the reply to `POST /api/requests` says `emails: true`.

## Logging

Log request ids, status codes and sizes. **Never log bodies**, because tokens are in them. Never log
an IP address or an email address: a failed email is logged with the service's code only. The database keeps an IP address only as an HMAC under that day's salt, for the daily cap, and
deletes both once the day is over (D48).
