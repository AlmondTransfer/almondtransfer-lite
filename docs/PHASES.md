# Phases — do not skip ahead

A phase is done when its exit criteria pass **in CI**, not when the code looks finished.

| # | deliverable | exit criteria |
|---|---|---|
| 0 | Scaffold: pnpm workspace, TypeScript strict, lint, unit tests (D18), Playwright, `pnpm gate`, CI, LICENSE, SECURITY.md | `pnpm gate` green locally and in CI on an empty app; CI uses a frozen lockfile; a secret scanner runs over the full history |
| 1 | Crypto core per CRYPTO.md and FORMAT.md (after operator approval), including the private-link derivation | Known-answer tests pass; the attack tests are each seen failing once; round trips including 1 GB+ at flat memory; `age` CLI interoperability if age is chosen |
| 2 | Storage and API: the S3-compatible storage interface, metadata, presigned multipart, the capability tokens, the plan and usage events (D19) | A 5 GB file sent and saved through **real R2** from a **real browser** (CORS proven there, not from Node); the same storage tests pass against Garage, a self-hostable S3-compatible server (D27); C3, C5 and C8 pass; usage totals match a scripted run |
| 3 | UI: the three screens; designs shown and chosen first | Playwright passes on Chromium, Firefox and WebKit; C1, C4 and C7 pass; the BROWSERS.md download approaches verified on each engine; the UI makes no claim beyond THREAT-MODEL.md |
| 4 | Expiry, abuse and limits: lifecycle rules, the scheduled job, Turnstile, rate limits, report button, takedown, the service-wide safeguards (D19) | C6 passes; rate limits hold against a scripted client; each safeguard alerts at 80% and refuses at 100% against a scripted client |
| 5 | Launch | The real-device matrix in BROWSERS.md passes; OPEN-SOURCE-AND-LAUNCH.md checklist complete. An outside security review is taken when a free one is offered, and its findings closed or recorded; launch does not wait for it (D51) |

Do not build UI to demo earlier phases; test them from scripts and tests.
