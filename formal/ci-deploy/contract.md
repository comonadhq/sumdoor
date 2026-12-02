# S0 — Production deploy pipeline graph filtering, check reuse, and build caching

- [criterion:CI-DEPLOY-GRAPH] `production.yml` `dorny/paths-filter` covers every transitive workspace package dependency per service without broad `packages/!(supabase)/**` over-triggering on `website` and `docs`.
- [criterion:CI-DEPLOY-WAIT] `production.yml` `gates` waits for an in-flight `check.yml` run on `GITHUB_SHA` instead of duplicating monolithic gates, decouples static `website` and `docs` deploys from `deploy-api`, and preserves `cancel-in-progress: false`.
- [criterion:CI-DEPLOY-DOCKER] `apps/api/Dockerfile` retains `turbo prune @sumdoor/api --docker` and mounts BuildKit cache for `/root/.bun/install/cache`.
