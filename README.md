# Almond Transfer Lite

Share files with one link, or ask anyone for theirs, end-to-end encrypted with post-quantum cryptography.
No accounts, nothing to install.

> **Status: live** at [almondtransfer.app](https://almondtransfer.app), and as an image to
> [host yourself](docs/SELF-HOSTING.md). No outside firm has reviewed it yet.

## How it works

**Share files.** You choose files, and your browser encrypts them before they are uploaded. You get one
link, which holds the key and opens them. It can't add or delete anything: only your browser can. The files
are deleted when the link ends.

**Ask for files.** The files come to you, and only you can open them:

1. You click **Ask for files**. Your browser creates a key pair: ML-KEM-768 with X25519 (hybrid).
2. You share the request link. Anyone with it can send you files.
3. Their browser encrypts each file to your key before uploading. The server stores only encrypted data.
4. Only you can open the files: in the same browser, or anywhere with your private link. Each file is
   deleted when the time you chose is up.

Files use the open [age](https://age-encryption.org) format, so you can also decrypt a download with the
`age` command-line tool.

What the server can see, and the limits of encryption in a web page: [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Development

Requires Node 26, pnpm 11 and Docker (the storage tests run a throwaway S3-compatible server).

```sh
pnpm install
pnpm exec playwright install chromium firefox webkit
pnpm gate
```

`pnpm gate` runs lint, typecheck, the build, unit tests and browser tests, and sends 1 GiB through each
browser to check memory stays flat; it takes about three minutes and needs a little over 1 GB of free
disk. CI runs the same checks on every push, in parallel, with 5 GiB through each browser
(`pnpm test:large`; `pnpm gate:full` runs everything at that size locally). The unit tests download the pinned `age` command-line tool into `.tools/` on first run, to check
that files we make open with it, and start a [Garage](https://garagehq.deuxfleurs.fr) container for the
storage and API tests, removed when they finish.

## Documentation

| file | for |
|---|---|
| [PRODUCT](docs/PRODUCT.md) | the screens, the limits, what the product may and may not claim |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | components, links, data model, API, storage |
| [CRYPTO](docs/CRYPTO.md) | the cryptography and how it was verified |
| [THREAT-MODEL](docs/THREAT-MODEL.md) | adversaries, claims and their tests, known limits |
| [BROWSERS](docs/BROWSERS.md) | what works where, and the device test matrix |
| [SELF-HOSTING](docs/SELF-HOSTING.md) | running your own copy with Docker |
| [TAKEDOWN](docs/TAKEDOWN.md) | taking a request down after an abuse report |
| [PHASES](docs/PHASES.md) | the build order and each phase's exit criteria |
| [DECISIONS](docs/DECISIONS.md) | every decision and why |

## Self-hosting

One container runs the app, the storage for its files and HTTPS. Put your domain in
[compose.yaml](compose.yaml), then `docker compose up -d`. Instructions, and how to use a bucket you
already have, such as Cloudflare R2: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md). `pnpm test:compose`
builds the image and tests it on this machine. CI builds and tests it for amd64 and arm64 on every push,
and publishes it from version tags.

## Licence

[AGPL-3.0](LICENSE). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).

By [Almond Transfer](https://almondtransfer.com).
