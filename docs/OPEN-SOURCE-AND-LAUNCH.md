# Open source and launch

## The repository

1. It lives under the company's GitHub organization, not a personal account.
2. **Its history starts from one reviewed snapshot** (DECISIONS D12, D60): every file read in full and
   secret-scanned. Every commit since is public, so a mistake cannot be taken back.

## Repository, from the first commit

- `LICENSE` (DECISIONS D2), `README.md`, `SECURITY.md` (a private reporting address or GitHub private
  vulnerability reporting), `CONTRIBUTING.md`.
- **No outside code contributions for now** (D51), so no contributor agreement yet. Issues and security
  reports are welcome.
- Branch protection on `main`: required CI, no force-push.
- Secret scanning with push protection, plus gitleaks in CI.
- Dependabot or Renovate, with grouped updates.
- **Nothing private in history, ever.** If a secret lands, rotate it — deleting the commit is not enough.

## Trust in the shipped code

- A strict page policy (D49): `default-src 'none'`; the page's one script and one set of styles, each
  allowed by its SHA-384 hash; Trusted Types required (ARCHITECTURE.md, "The page's policy").
- Still to do: a reproducible build, so the same commit gives the same bytes, with the hash of each
  release published, and a "verify this build" page explaining how to compare it.

## Launch checklist

- [x] almondtransfer.app registered; DNSSEC on; HTTPS (enforced by the `.app` TLD); checked 2026-12-19
- [x] Terms of service, privacy notice and acceptable use policy, in this project's own words (D51, D56)
- [x] The repository public, so the site's links to the code work, before production (D51, D60)
- [x] The Docker image published on ghcr.io, built by CI from release tags, once the repository is public (D52, D66);
  1.0.0 pulled without signing in, for amd64 and arm64, and its signed record checked, 2026-12-21
- [ ] An application for a free outside security review sent (D51); the FAQ says none has been done
- [x] An abuse address, a report button and a takedown runbook (D41, D50, D57)
- [ ] A security contact, tested: GitHub's private reporting (SECURITY.md), named by security.txt (D65)
- [x] A Cloudflare cost alert and usage limits (D47)
- [x] Every limit verified against the deployed API (C5, D58)
- [ ] The real-device matrix in BROWSERS.md passed
- [ ] Search Console and Bing Webmaster Tools: the domain verified, `sitemap.xml` submitted (D67)
- [x] "How it works" page: post-quantum, metadata, the JavaScript limit
- [x] Footer "By Almond Transfer" linking to almondtransfer.com
