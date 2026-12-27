---
name: add-capability-all-doors
description: Add a Sumdoor capability across tRPC, REST /v1, MCP, and the sumdoor CLI from one annotated procedure, updating every snapshot and verifying strict four-door parity. Use whenever you add or change a Door in apps/api/src/trpc/routers/.
---

# Add a capability on all four Doors

Every capability in Sumdoor has one source of truth: a single annotated tRPC procedure on the procedure ladder (`ADR 0006`, `ADR 0009`, `ADR 0011`). REST `/v1`, OpenAPI 3.1, MCP tool descriptors, and the `sumdoor` CLI derive from that definition.

## 1. Put the business rules in the context service

1. Keep pure domain logic in `packages/<ctx>` with zero I/O.
2. Put transactions, audit writes, and post-commit events in `apps/api/src/services/<ctx>/`.
3. Never accept `spaceId` as procedure input; derive `ctx.principal.spaceId` from the ladder.

## 2. Mount one annotated procedure on the ladder

Choose the lowest rung that fits (`apps/api/src/trpc/init.ts`):

- `spaceProcedure` for RLS-scoped Space reads and writes.
- `rowScoped(input, spaceOf)` when an ID input must return byte-identical 403 for missing and foreign rows.
- `privilegedProcedure` for `private.*` tables (requires AAL2 and `afterMutation` audit row).
- `superAdminProcedure(capability)` for global governance tables (`platform_audit` tee, AAL2).
- `internalProcedure` for Trigger-to-API job callbacks (no `.meta`, recorded in `PORTAL_ONLY` as jobs-only).

Attach `.meta({ rest, mcp, scope })` plus `.input(...)` and `.output(...)`:

- `scope` is a known scope in `packages/permissions/src/scopes.ts` (`.read` for queries, `.write` for mutations).
- `mcp.tool` equals the snake-case derivation of the tRPC path (`transactions.list` -> `transactions_list`).
- Destructive mutations set `destructiveHint: true` and `confirm: true` (I13 confirm-token flow).
- Mutations allowed before onboarding completes add `preOnboarding: true` (`DZ-77`) and update `tooling/parity/opt-outs.snapshot.json`.

If a capability is legitimately browser-only, omit `rest` and `mcp` and record it in your lane section of `packages/permissions/src/portal-only.ts` with a clear `reason` and `lands` block.

## 3. Add the CLI command entry

Until B25 replaces the hand-written table with the OpenAPI generator:

1. Add the command entry to your lane section of `packages/cli/src/commands.ts` matching the exact `operationId`, `method`, `path`, and `scope`. Add `confirm: true` when the `.meta` of the Door has it (`parity:doors` refuses a difference).
2. Wire the command handler in `packages/cli/src/cli.ts` using `requestRestDoor` and the global flags (`--json`, `--table`, `--agent`, `--profile`, `--yes`, `--dry-run`, `--stdin`). A row in `packages/cli/src/door-usage.ts` wires it for you. A handler that you write yourself passes `confirm` to `requestRestDoor`, so `--dry-run` shows the effect.

## 4. Regenerate snapshots and run gates

Run every command from the worktree root:

```bash
bun --filter @sumdoor/api openapi:snapshot
bun --filter @sumdoor/api tools:snapshot
bun tooling/parity/doors.ts --write
bun run permissions:verify
bun run parity:doors
bun run typecheck
bunx turbo lint --force
bun run docs:check
```

## 5. Prove read-back on all four Doors

Before opening a PR, verify the same write or read across all four Doors (`REVIEW.md` §4.3):

1. tRPC (`createCaller` / dashboard).
2. REST `/v1` (with `sumdoor_pat_` bearer, testing query-array round trips if applicable).
3. MCP (`tools/list` scope filter, `disabled_tools` hiding, and `tools/call` output shape).
4. CLI (`sumdoor <group> <verb> --json` and exit codes for missing scope or invalid flags).
