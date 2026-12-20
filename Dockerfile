# Almond Transfer Lite in one image (docs/SELF-HOSTING.md): the app, its storage (Garage) and HTTPS
# (Caddy), started by selfhost/start.ts. Base images are pinned by digest; dependencies come from the
# lockfile.
FROM dxflrs/garage:v2.6.0@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013 AS garage
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS caddy

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
RUN npm install --global --no-fund --no-audit --ignore-scripts pnpm@11.21.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/crypto/package.json packages/crypto/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
COPY packages/web/package.json packages/web/

FROM base AS pages
RUN pnpm install --frozen-lockfile --filter almondtransfer-lite --filter "@almondtransfer-lite/web..."
COPY packages packages
# A placeholder for the bucket's address in the page's policy: selfhost/start.ts puts in the real one.
RUN BUCKET_ORIGIN=https://bucket.invalid pnpm --filter @almondtransfer-lite/web build

FROM base AS server
RUN pnpm install --frozen-lockfile --prod --filter "@almondtransfer-lite/server..."

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
LABEL org.opencontainers.image.source="https://github.com/AlmondTransfer/almondtransfer-lite" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=garage /garage /usr/local/bin/garage
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
WORKDIR /app
COPY --from=server /src ./
COPY packages/crypto/src packages/crypto/src
COPY packages/server/src packages/server/src
COPY packages/server/migrations packages/server/migrations
COPY selfhost selfhost
COPY --from=pages /src/packages/web/dist packages/web/dist
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production
VOLUME /data
EXPOSE 80 443
CMD ["node", "selfhost/start.ts"]
