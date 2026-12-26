# S0 #615 contract: CI build-cache omits cross-branch .next/cache

- `[criterion:S615-OMIT-NEXT]` No cache step in `.github/actions/setup/action.yml` lists a `.next` path segment, including `.next/cache`, `apps/website/.next`, `apps/*/.next`, or `apps/*/.next/**` (`NextCacheNeverAdmitted`).
- `[criterion:S615-KEEP-TURBO-STORYBOOK]` `build-cache` still lists `.turbo/cache` and `packages/ui/node_modules/.cache/storybook` (`AdmittedBuildCacheIsSafe`).
- `[criterion:S615-KEY-V2]` `build-cache` uses the `build-v2-` key, never `build-v1-` (`OldKeyNeverAdmitted`).
- `[criterion:S615-RESTORE-KEYS]` every non-empty `build-cache` `restore-keys` line starts with `build-v2-`, never `build-v1-`, and is a prefix of `key` (`RestoreKeysNeverAdmitted`).
- `[criterion:S615-BUILD-CACHE]` No cache step lists a `.next` path segment. `build-cache` keeps the turbo and Storybook caches, uses a `build-v2-` key, and uses valid `restore-keys`.
