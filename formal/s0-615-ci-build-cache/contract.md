# S0 #615 contract: CI build-cache omits cross-branch .next/cache

- `[criterion:S615-OMIT-NEXT]` `.github/actions/setup/action.yml` `build-cache` does not list `apps/dashboard/.next/cache`, `apps/website/.next/cache`, or `apps/docs/.next/cache` (`NextCacheNeverAdmitted`).
- `[criterion:S615-KEEP-TURBO-STORYBOOK]` `build-cache` still lists `.turbo/cache` and `packages/ui/node_modules/.cache/storybook` (`AdmittedBuildCacheIsSafe`).
- `[criterion:S615-KEY-V2]` `build-cache` uses the `build-v2-` key and restore-keys prefix, never `build-v1-` (`OldKeyNeverAdmitted`).
- `[criterion:S615-BUILD-CACHE]` The setup action admits a `build-cache` only when it omits `.next/cache`, keeps the turbo and Storybook caches, and uses `build-v2-`.
