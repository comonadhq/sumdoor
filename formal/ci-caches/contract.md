# S0 — Shared CI setup actions, blobless clones, and secret-free caches

- [criterion:CI-CACHE-POLICY] `.github/workflows/check.yml`, `.github/actions/setup/action.yml`, and `.github/actions/setup-supabase/action.yml` use blobless `fetch-depth: 0` checkouts, pin `actions/cache` to a commit SHA, cache `~/.bun/install/cache` plus `node_modules` keyed on `bun.lock`, cache `.turbo/cache` and Supabase Docker images, and admit no secrets or `.env` files in cache keys or paths.
