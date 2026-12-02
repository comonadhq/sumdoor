# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4.5-slim AS base
WORKDIR /app

FROM base AS pruner
COPY . .
RUN bunx turbo@2.11.13 prune @sumdoor/api --docker

FROM base AS installer
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock ./bun.lock
COPY tooling/stubs/sharp ./tooling/stubs/sharp
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --ignore-scripts --production

FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3502
ARG SUMDOOR_BUILD_SHA=dev
ENV SUMDOOR_BUILD_SHA=${SUMDOOR_BUILD_SHA}

COPY --from=installer /app/node_modules ./node_modules
COPY --from=installer /app/packages ./packages
COPY --from=installer /app/apps ./apps
COPY --from=pruner /app/out/full/ .
COPY --from=pruner /app/packages/db/certs/supabase-prod-ca-2021.crt /app/certs/supabase-prod-ca-2021.crt

USER bun
EXPOSE 3502
CMD ["bun", "apps/api/src/index.ts"]
