# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4.2-slim AS base
WORKDIR /app

FROM base AS pruner
COPY . .
RUN bunx turbo prune @nech/api --docker

FROM base AS installer
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile --ignore-scripts

FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3502
ARG NECH_BUILD_SHA=dev
ENV NECH_BUILD_SHA=${NECH_BUILD_SHA}

COPY --from=installer /app/node_modules ./node_modules
COPY --from=pruner /app/out/full/ .
COPY --from=installer /app/apps/api/node_modules ./apps/api/node_modules

USER bun
EXPOSE 3502
CMD ["bun", "apps/api/src/index.ts"]
