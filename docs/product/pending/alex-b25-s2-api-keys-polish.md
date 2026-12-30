# Pending register rows for `alex/b25-s2-api-keys-polish`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B25 | in progress (S1 and S2) · [#770](https://github.com/comonadhq/sumdoor/pull/770) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-381 | Only the owner at AAL2 can change disabled tools on an active API key. Access clears the local cache after commit. Each MCP request reads the current key so another API process sees the change immediately. Only creation sends a security email. | 2026-12-30 | session B25/S2 | ADR 0011 D4 and `apps/api/src/services/access/api-keys.ts` | B25/S2 |
