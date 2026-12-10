# syntax=docker/dockerfile:1
# One image recipe for every service: docker build -f backend/Dockerfile --build-arg SERVICE=auth-service .
# (the build context is the repository root, because the services share the npm workspace)

FROM node:22-alpine AS base
# the Prisma query engine needs OpenSSL on Alpine
RUN apk add --no-cache openssl
WORKDIR /app

# all workspace manifests: npm ci checks the lock file against every one of them
FROM base AS manifests
COPY package.json package-lock.json ./
COPY backend/tsconfig.base.json backend/
COPY backend/shared/package.json backend/shared/
COPY backend/auth-service/package.json backend/auth-service/
COPY backend/profile-service/package.json backend/profile-service/
COPY backend/schedule-service/package.json backend/schedule-service/
COPY backend/booking-service/package.json backend/booking-service/
COPY backend/payment-service/package.json backend/payment-service/
COPY backend/search-service/package.json backend/search-service/

# development (infra/docker-compose.dev.yml): every workspace's dependencies, built for Linux. No source is
# copied: backend/ is mounted from the host and each service reloads on change.
# Runs as root so it can write the mounted folders and the volumes Compose creates.
FROM manifests AS dev
RUN npm ci
# file events don't reach containers from Windows or macOS folders: tsx watch polls instead
ENV NODE_ENV=development \
    PATH=/app/node_modules/.bin:$PATH \
    CHOKIDAR_USEPOLLING=true \
    CHOKIDAR_INTERVAL=500
# generous start period: prisma generate, migrations and the first compile come first
HEALTHCHECK --interval=10s --timeout=3s --start-period=180s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" > /dev/null || exit 1

FROM manifests AS build
ARG SERVICE
RUN npm ci --include-workspace-root --workspace @mirona/shared --workspace @mirona/${SERVICE}
COPY backend/shared backend/shared
COPY backend/${SERVICE} backend/${SERVICE}
RUN npm run build -w @mirona/shared && npm run build -w @mirona/${SERVICE}

# runtime dependencies only; the Prisma CLI stays (it's a dependency) for `prisma migrate deploy`
FROM manifests AS prod-deps
ARG SERVICE
RUN npm ci --omit=dev --workspace @mirona/shared --workspace @mirona/${SERVICE} && npm cache clean --force

FROM base AS runtime
ARG SERVICE
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/backend/shared/package.json backend/shared/
COPY --from=build /app/backend/shared/dist backend/shared/dist
COPY --from=build /app/backend/${SERVICE}/package.json backend/${SERVICE}/
COPY --from=build /app/backend/${SERVICE}/prisma backend/${SERVICE}/prisma
COPY --from=build /app/backend/${SERVICE}/generated backend/${SERVICE}/generated
COPY --from=build /app/backend/${SERVICE}/dist backend/${SERVICE}/dist
WORKDIR /app/backend/${SERVICE}

USER node
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" > /dev/null || exit 1
# migrations are applied on start (Prisma takes a lock, so replicas don't race)
CMD ["sh", "-c", "/app/node_modules/.bin/prisma migrate deploy && node dist/server.js"]
