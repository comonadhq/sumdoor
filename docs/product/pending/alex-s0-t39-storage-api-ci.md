# Pending register rows — `alex/s0-t39-storage-api-ci`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-295 | **One setup action starts the Storage API in each CI job that runs database tests.** `.github/actions/setup-supabase` runs `supabase start` with Postgres, Kong, Auth and Storage, and excludes the ten other services. Kong is the only way to Storage from the runner. Auth stays, because `supabase status` prints `SECRET_KEY` only while Auth runs. PostgREST and imgproxy stay out: Storage reads Postgres directly, and `config.toml` sets no image transformation. The CLI only warns about an exclusion that it does not know, so `tooling/ci/storage-api.test.ts` refuses such a name. The action reads the `vault` bucket after `supabase db reset`, which restarts Storage, and then exports `SUPABASE_URL` and `SUPABASE_SECRET_KEY`. `db-test` and `db-integrity` of `check.yml` and the `gates` job of `production.yml` use the action, so there is one service list. `db-integrity` calls no Storage API, but it is the only job of `check.yml` that proves the start and reset order of `gates`. No workflow has an e2e shard yet. The test refuses a job that runs `playwright test` or an `e2e` script without the action, so the PR that adds the shards starts Storage in them. The suite of `@sumdoor/api` needs the two variables outside CI also, and `stack:new` and `dev-bootstrap` write them in the root `.env`. | 2026-12-24 | session S0 (T39) | `.github/actions/setup-supabase/action.yml`; `tooling/ci/storage-api.ts`; `docs/DEPLOYMENT.md` §5.4 | T39 (#356); B09/S5; B11/S3 |
