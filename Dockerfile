# syntax=docker/dockerfile:1
FROM node:22.15.0-bookworm-slim@sha256:557e52a0fcb928ee113df7e1fb5d4f60c1341dbda53f55e3d815ca10807efdce AS node-base

FROM node-base AS build
WORKDIR /workspace
ENV CI=true
RUN npm install --global pnpm@12.30.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/scheduler/package.json apps/scheduler/
COPY apps/outbox-publisher/package.json apps/outbox-publisher/
COPY apps/monitor-worker/package.json apps/monitor-worker/
COPY apps/notification-worker/package.json apps/notification-worker/
COPY apps/web/package.json apps/web/
COPY packages/database/package.json packages/database/
COPY packages/email/package.json packages/email/
COPY packages/logger/package.json packages/logger/
COPY packages/queue/package.json packages/queue/
RUN --mount=type=cache,id=argus-pnpm,target=/pnpm/store \
    pnpm install --store-dir=/pnpm/store --frozen-lockfile

COPY tsconfig.base.json ./
COPY docs/openapi.yaml docs/openapi.yaml
COPY apps/ apps/
COPY packages/ packages/
RUN pnpm -r --filter '!@argus/web' run build
RUN pnpm exec tsc --ignoreConfig --target ES2022 --module NodeNext --strict --skipLibCheck \
      --outDir /migrations-script packages/database/scripts/migrate.ts
RUN --mount=type=cache,id=argus-pnpm,target=/pnpm/store \
    for app in api scheduler outbox-publisher monitor-worker notification-worker; do \
      pnpm --filter "@argus/$app" deploy --prod --prefer-offline --frozen-lockfile \
        --store-dir=/pnpm/store "/artifacts/$app" || exit; \
    done && \
    pnpm --filter @argus/database deploy --prefer-offline --frozen-lockfile \
      --store-dir=/pnpm/store /artifacts/migrator

FROM node-base AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node

FROM runtime AS api
COPY --from=build /artifacts/api/ ./
RUN node --input-type=module -e 'import argon2 from "argon2"; const probe = "build probe"; if (!(await argon2.verify(await argon2.hash(probe), probe))) process.exit(1)'
CMD ["node", "dist/index.js"]

FROM runtime AS scheduler
COPY --from=build /artifacts/scheduler/ ./
CMD ["node", "dist/index.js"]

FROM runtime AS outbox-publisher
COPY --from=build /artifacts/outbox-publisher/ ./
CMD ["node", "dist/index.js"]

FROM runtime AS monitor-worker
COPY --from=build /artifacts/monitor-worker/ ./
CMD ["node", "dist/index.js"]

FROM runtime AS notification-worker
COPY --from=build /artifacts/notification-worker/ ./
CMD ["node", "dist/index.js"]

FROM runtime AS maintenance
COPY --from=build /artifacts/scheduler/ ./scheduler/
COPY --from=build /artifacts/migrator/package.json ./migrator/package.json
COPY --from=build /artifacts/migrator/node_modules/ ./migrator/node_modules/
COPY --from=build /migrations-script/migrate.js ./migrator/dist/migrate.js
COPY --from=build /workspace/packages/database/migrations/ ./migrator/migrations/
CMD ["node", "migrator/dist/migrate.js"]

FROM build AS frontend
ARG VITE_GOOGLE_CLIENT_ID
ARG VITE_DASHBOARD_REFRESH_SECONDS=30
RUN pnpm --filter @argus/web run build

FROM nginx:1.28.3-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236 AS nginx
COPY --from=frontend /workspace/apps/web/dist/ /srv/argus-web/
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
USER 101:101
ENTRYPOINT ["nginx", "-g", "daemon off;"]
