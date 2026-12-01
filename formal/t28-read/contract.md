# S0 — T28 Read<T> and Reason in packages/permissions

Contract for `@sumdoor/permissions/read` and its UI consumer `@sumdoor/ui/read` (issue #299, DS-168 (4), `docs/product/module-map.md` §1, `docs/product/design-system.md` §4).

## Criteria

- [criterion:T28-REASONS] `READ_REASONS` holds all 17 canonical `module-map.md` §1 values plus `no_balance` and `needs_review` with no duplicates, `NOT_ENABLED_REASONS` is the exact four-member subset, and removing or renaming any value is refused by tests.
- [criterion:T28-READ-SHAPE] `Read<T>` models `ready`, `partial`, `not_available`, `not_enabled` (with optional `detail?: string`), and `empty` so absent or disabled states never carry `data` or coerce to zero.
- [criterion:T28-UI-MEMBERS] `packages/ui/src/read.ts` takes its server states and reason types directly from `@sumdoor/permissions/read`, and `ReadValue` renders `not_enabled` without zero coercion while preserving rendered DOM output for existing states.
