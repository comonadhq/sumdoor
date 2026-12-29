# Pending register rows — `alex/s0-cli-allow-empty-body`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-404 | **Each CLI POST command declares whether it accepts an empty JSON object.** After path substitution, the CLI sends `{}` only for commands with `allowEmptyBody: true`. Other empty POST requests return `EXIT_CODES.USAGE` before any network call. The flag preserves the existing behaviour of `activities.undo`, `imports.confirm` and `imports.undo`. | 2026-12-29 | session S0 — cli-allow-empty-body | `docs/product/blocks/B19.md` §Doors and permissions, `packages/cli/src/commands.ts`, `packages/cli/src/cli.ts` | S0 for B19/S5b (#445) |
