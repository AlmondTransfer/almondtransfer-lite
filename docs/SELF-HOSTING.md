# Host it yourself

One container runs everything: the app, the storage for its files, and HTTPS with free certificates from
Let's Encrypt, renewed on their own.

## What you need

- A Linux server with Docker, reachable from the internet on ports 80 and 443, with nothing else using
  them.
- A domain name with two records pointing at the server: `example.com` and `files.example.com`. The files
  get an address of their own, so that nothing stored can ever run as part of the app's pages.

## Start

1. Download [compose.yaml](../compose.yaml) to the server:

   ```sh
   curl -fsSLO https://raw.githubusercontent.com/AlmondTransfer/almondtransfer-lite/main/compose.yaml
   ```

2. In `compose.yaml`, replace `example.com` with your domain.
3. Start it:

   ```sh
   docker compose up -d
   ```

Open `https://example.com`. The first start takes a minute while the certificates arrive. To see what it
is doing: `docker compose logs -f`.

## Update

```sh
docker compose pull && docker compose up -d
```

**From 1.x to 2**, which adds sharing files with a link: back up, change `:1` to `:2` in `compose.yaml`,
then update as above. The database is brought up to date as the container starts. If you don't want people
to share files from your copy, set `PLAN: '{"share": false}'` ("Settings"): the server then refuses every new
share. The Share files tab stays on the first page, and says so when someone tries it.

**From 2.0 to 2.1**: update as above. There is nothing to change. 2.1 can email people when files reach
their inbox. That is off until you set `MAIL_URL`, `MAIL_KEY` and `MAIL_FROM` (below).

## Check the image

The image is built for amd64 and arm64 by the repository's own workflow
([image.yml](../.github/workflows/image.yml)), from a version tag on `main`, and GitHub signs a record of
the commit and the workflow that built it. To check it, with GitHub's `gh` tool:

```sh
gh attestation verify oci://ghcr.io/almondtransfer/almondtransfer-lite:2 --repo AlmondTransfer/almondtransfer-lite
```

`:2` follows the latest 2.x release. To update only when you choose, put a whole version, such as
`:2.1.1`, in `compose.yaml`.

## Back up

Everything it keeps is in its `data` volume: the database, the keys, the files and the certificates. Stop
it (`docker compose stop`), copy the volume, start it again. Files are kept for at most 3 days, so the
database and the keys are what matter most.

## Use storage you already have

To keep the files in a bucket you already have, such as Cloudflare R2 or another S3-compatible service,
add its settings to `compose.yaml`. Then `files.example.com` is not needed. Put the secret in a file named `.env`
next to `compose.yaml` (`S3_SECRET_ACCESS_KEY=…`), never in `compose.yaml` itself:

```yaml
    environment:
      DOMAIN: example.com
      S3_ENDPOINT: https://<account-id>.r2.cloudflarestorage.com
      S3_REGION: auto
      S3_BUCKET: <bucket>
      S3_ACCESS_KEY_ID: <key id>
      S3_SECRET_ACCESS_KEY: ${S3_SECRET_ACCESS_KEY}
```

Give the keys read and write access to that one bucket, nothing more. Then give the bucket two rules, in
its provider's dashboard:

- **CORS**: allow the origin `https://example.com`, the methods `PUT`, `GET` and `HEAD`, the request
  header `range`; expose the headers `ETag` and `Content-Range`; max age 3600 seconds.
- **Lifecycle**: delete objects under `files/` 7 days after they are made, and abort unfinished
  multipart uploads after 1 day. Set no rule for `held/`, where files locked for the police are
  kept. The app deletes files within minutes when their time is up; these rules
  are the backstop.

If the keys may change the bucket's settings, one command sets both rules instead:

```sh
docker compose run --rm -e APP_ORIGIN=https://example.com almondtransfer node selfhost/setup.ts bucket
```

## Settings

| Setting | |
|---|---|
| `DOMAIN` | The app's address, without `https://`. Its files are at `files.` and the domain. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | A bucket elsewhere, as above. |
| `PLAN` | This instance's own limits, as JSON: per-visitor rates (`rates`), requests and shares per visitor a day (`requestsPerVisitorPerDay`, `sharesPerVisitorPerDay`), emails a day (`emailsPerDay`, `confirmsPerVisitorPerDay`, `confirmsPerAddressPerDay`), `"share": false` to turn sharing off, and the service-wide safeguards (`safeguards`), as in [plan.ts](../packages/server/src/plan.ts). For example `PLAN: '{"requestsPerVisitorPerDay":50}'`. |
| `MAIL_URL`, `MAIL_KEY`, `MAIL_FROM` | Optional: a service that sends email, for people who ask to be told when files arrive. It must take a `POST` of JSON with `from`, `to`, `subject`, `text` and `html`, and the key as a bearer token, as [Resend](https://resend.com/docs/api-reference/emails/send-email) does: `MAIL_URL: https://api.resend.com/emails`. `MAIL_FROM` is the sender's address, on a domain set up with that service. Without them, no emails are offered. |

## Good to know

- **Abuse reports and safety alerts** are written to the container's log (`docker compose logs`), not
  emailed. Read them there.
- **To take a link down, or lock it for the police**: `docker compose exec almondtransfer node
  selfhost/takedown.ts <id or link>`. Read [TAKEDOWN.md](TAKEDOWN.md) before the first report: the law may ask
  you to act.
- **No terms or privacy notice.** The hosted service's describe Cloudflare's hosting; publish your own
  if you need them.
- **No security.txt.** The hosted service's points to this project's private reporting; a server you
  run is yours to answer for.
- **No bot check.** The hosted service checks that people asking, sending or reporting are not bots, with
  Cloudflare Turnstile. This image does not: it limits how often each visitor can ask instead (`PLAN`).
- **Logs** hold no visitor's address: the app logs each call's method, path and status, the storage only
  its warnings, and the HTTPS server no requests.
- **Search engines**: the image's pages are drawn by their script, so a search engine that runs none
  sees only their title and description; it has no `robots.txt`, sitemap or `llms.txt`, which need the site's address.
  The hosted service draws them at deploy (`scripts/deploy.ts`).
- **Without the published image**, build it from the code and start it the same way:

  ```sh
  git clone https://github.com/AlmondTransfer/almondtransfer-lite.git && cd almondtransfer-lite
  docker build -t ghcr.io/almondtransfer/almondtransfer-lite:2 .
  docker compose up -d
  ```

- **How it is put together**: [ARCHITECTURE.md](ARCHITECTURE.md), "Self-hosting".
