# CLAUDE.md — operating manual

Read this file and everything in `docs/` at the start of every session. It overrides your defaults.

## 1. What this is

**Almond Transfer Lite**, at **almondtransfer.app**, is a free, open-source, no-login way to **request files securely**.

1. A requester clicks one button. Their browser generates a post-quantum key pair
   (hybrid ML-KEM-768 + X25519, `docs/CRYPTO.md`).
2. They share the **request link**. Anyone holding it can upload files.
3. The uploader's browser encrypts each file to the requester's public key and uploads only ciphertext.
4. Only the requester can open the files: on the same browser automatically, or anywhere with their
   **private link**. Files expire.

**The users are not technical.** An accountant and their client must be able to use it without reading
anything. Simplicity is a requirement, not polish.

It is made by Almond Transfer (almondtransfer.com) and links to it, but shares no code, infrastructure,
accounts or data with it.

**This repository is public, with its whole history.** Nothing private goes in it, in any file or commit
message: no secrets, no personal details, nothing internal about Almond Transfer.

The code is open source and self-hostable with **any S3-compatible bucket**. The hosted service at
almondtransfer.app uses Cloudflare R2.

## 2. Non-negotiable properties

| # | Property |
|---|---|
| L1 | The server never sees plaintext file contents, file names, or any key that can decrypt them. |
| L2 | Private keys exist only in the requester's browser and the private link's fragment (`#…`). The server never stores a private key, sealed or otherwise, and never receives the private link's secret: never in a request body, header, URL path, query string, log, or server storage. |
| L3 | Every ciphertext chunk is authenticated and bound to its position. Truncation, reordering and splicing are detected. |
| L4 | Memory is bounded and flat regardless of file size. A 5 GB file must work in a browser tab. |
| L5 | No third-party scripts, analytics, fonts or CDNs on the app's pages. A key kept in browser storage is readable by any script on the origin, so this property also protects keys. |
| L6 | The UI claims only what the code enforces (`docs/THREAT-MODEL.md`, "Claims"). Never "military grade", never "certified" or "compliant". |
| L7 | Every limit (size, count, expiry, downloads, rate) is enforced server-side, never only in the UI. |

If a change would break one of these, stop and ask.

## 3. Stop and ask — the short, hard list

1. **Any cryptographic choice** beyond what `docs/CRYPTO.md` records as decided: construction details,
   nonce scheme, key derivation labels, file format, token derivation, library version changes.
2. **Any new runtime dependency.** For dev dependencies, say what and why in the commit body.
3. **Anything that changes live infrastructure**: deploys, bucket, CORS or lifecycle changes, DNS,
   secrets, repository visibility. Show the diff or plan, then wait for an explicit "yes" **for that run**.
   An earlier yes does not carry over.
4. **Spending** beyond trivial, including device-testing services and the security review. Say the number.
5. **Anything that would weaken L1–L7.**

Everything else: decide, record it in `docs/DECISIONS.md`, and say so in one line at the top of your
report. A question you could have answered yourself costs a round trip.

## 4. Cryptography rules

- **Never invent a construction.** Use published specs and a reviewed library.
- **Cite specs from the text, not from memory.** Read the section before writing the citation. Drafts
  change: record the exact revision you implemented.
- **Hybrid always**: a break of ML-KEM or of X25519 alone must not expose a file.
- **Known-answer tests** against the spec's vectors or an independent implementation. A round-trip test
  passes on two matching bugs. A part with no external vectors is never called "verified".
- **Nonce reuse is a stop-work bug.**
- Randomness from `crypto.getRandomValues`. Zero key buffers after use where possible.

## 5. Testing — the gate

`pnpm gate` — lint, typecheck, build, unit tests with the crypto vectors, browser tests in three engines,
and the browser memory tests at 1 GiB — runs before every commit, in about three minutes. **Never commit
on red.** Never `--no-verify`, never skip or disable a check, never loosen a threshold to make it pass. If
a check looks wrong, say so and stop.

**CI runs the same checks on every push, in parallel jobs, with the memory tests at the full 5 GiB** (L4).
Keep working while it runs; wait for it before a deploy; a red push is fixed or reverted before anything
else. `pnpm gate:full` runs the 5 GiB tests locally too.

Rules that come from real failures:

- **A test only ever seen passing is not validated.** Every negative test ("is rejected", "cannot",
  "never") must be seen **failing** once against a deliberate break. Record that mutation in the test file.
- **Prove the mutation applied** before believing a green result. A break that silently failed to apply
  looks exactly like a guard that found nothing.
- **Absence assertions** (`toBeNull`, `not.toContain`, `every()` over a list) pass on a broken or empty
  setup. Pair each with a positive control proving the setup ran.
- **A fixture doing work the real system does not do** is a second implementation, and the tests are
  then about it.
- **Browser behaviour is only evidence in a real browser**: CORS, CSP, downloads, storage quotas, service
  workers. Node cannot see CORS. **Playwright's WebKit is not Safari**: before launch, test on real Safari
  and a real iPhone (`docs/BROWSERS.md`).
- **Memory tests use real sizes.** Assert the fixture is the size you asked for before measuring it.
- **After every deploy, probe the deployed path** with the PASSING case on the real transport, not only
  the refusals. A gate that refuses everything passes every negative test.
- **Before recording an absence, prove the search could have found the thing.** An empty grep is not a fact.

## 6. Engineering constraints

- **Streaming only.** Never `await file.arrayBuffer()` on a user file. Never accumulate chunks.
- **Uploads go browser → bucket directly** through short-lived presigned multipart URLs. The API never
  carries file bytes.
- **Upload one part at a time from a bounded buffer** with a normal `fetch`. Do not use streaming request
  bodies: only Chromium supports them.
- **Multipart parts are uniform in size** except the last (an R2 requirement): cut the ciphertext stream
  at fixed byte offsets. The age header comes before the first chunk, so parts cannot also align to
  chunks (DECISIONS D17).
- **Storage through the S3 API only**, so any S3-compatible bucket works. No provider-specific features
  in the data path.
- **Prior art, not a source**: SkySend (AGPL) solves a similar problem. Learn from its public design;
  never copy or translate its code into this repository (DECISIONS D14).
- **Small, auditable client**: TypeScript and plain DOM. A UI framework needs an ADR.
- Pin exact versions, commit the lockfile, and run CI with a frozen lockfile.
- **Secrets** live in the deploy platform's secret store and CI secrets only. Local secret files are
  gitignored. **The repository is public and its whole history with it**: check every commit for
  anything private.

## 7. Git

Small commits, one logical change each: `type(area): summary`, where type is one of feat, fix, docs,
test, refactor, chore, ci. Never force-push `main`. A decision that closes off an alternative goes in
`docs/DECISIONS.md` in the same commit as the code that implements it.

## 8. Reporting

- Lead with anything that needs a decision. If nothing does, say so in the first line.
- Say what you verified and how: the command, and the line of output that decided it.
- Say what you did not verify. "Unverified" beats an implied "works".
- CI status names the commit: "CI green on `abc1234`", not "CI green".

## 9. Operator preferences

- Short UI copy and short reports. Say the thing and stop.
- Plain words in the UI. No jargon on the main screens; technical detail goes on "How it works".
- Before building a whole screen, show two or three designs as screenshots of real pages.
- Deploys: plan or diff first, then wait.
