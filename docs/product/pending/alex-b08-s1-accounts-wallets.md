# Pending register rows — `alex/b08-s1-accounts-wallets`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B08 | in progress (S1) — [#560](https://github.com/comonadhq/sumdoor/pull/560) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-205 | **An MCP tool takes an Account by its id or its name, and the MCP server resolves it before it calls the Door.** `ACCOUNT_ARGUMENT_OF_TOOL` in lane A's section of `apps/api/src/mcp/resolvers.ts` names the argument of each tool that takes an Account. A later tool adds one line. `apps/api/src/mcp/server.ts` calls `withResolvedAccount` for each tool call. That file is a shared file, which a Spine PR changes (programme §2). The board makes an exception for this one edit, because `resolveNameOrId` had no caller without it (Hardening 1 of [#560](https://github.com/comonadhq/sumdoor/pull/560), M3). The resolver reads through `readAccount` and `readAccounts` of `services/ledger/accounts.ts` under the claims of the caller. REST, tRPC and the CLI take the id only. The queries that this Session adds to `packages/db/src/queries/accounts.ts` are `getAccountSpaceId`, `lockAccount` and `listLinkCandidates`. `lockAccount` takes `FOR UPDATE`, so no Transaction, Valuation or Daily balance can name the Account between the test of a change and its write. The inverse operations are `revertAccountChange` and `revertWalletChange`. Each takes the `undo` of the event, locks the row and compares each value of `after` with it. When a value moved, it answers 409 `CONFLICT` `undo_stale` (DS-174). It also gives the refusals of the update, and each event that it returns has a null `undo`. `lockWallet` in `packages/db/src/queries/wallets.ts` locks the Wallet. A name on these Doors is valid text with at least one visible character. A stored currency code comes from `currencies`, and `openedAt` starts at year 1. | 2026-12-24 | session B08/S1 | `apps/api/src/mcp/{resolvers,server}.ts`; `apps/api/src/services/ledger/{accounts,wallets}.ts`; `packages/db/src/queries/{accounts,wallets}.ts` | B08/S1; B08/S2; B08/S3; T36 (#307) |
| DS-206 | **Each context can import `services/emission.ts`, and that module imports only `events.ts` modules.** DS-281 makes `emission.ts` the one module that loads the events of every context. The rule `cross-context-via-contracts-only` of DS-204 had no line for it and refused each import of it. `judgeServiceImport` now admits an import of that one module. It refuses an import by `emission.ts` of any module that is not the `events.ts` of a mapped context, `services/jobs` and the modules outside `services` among them. A planted breach of each kind proves it. T27 ([#550](https://github.com/comonadhq/sumdoor/pull/550), DS-284) landed this rule after B07/S8 ([#545](https://github.com/comonadhq/sumdoor/pull/545)). B08/S1 checks the Account and Wallet imports against it. | 2026-12-24 | session B08/S1 | `tooling/boundaries.test.ts`; `docs/product/domain/context-map.md` §5 | B08/S1 |
