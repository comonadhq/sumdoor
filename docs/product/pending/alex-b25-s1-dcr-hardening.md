# Pending register rows for `alex/b25-s1-dcr-hardening`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B25 | in progress (S1) · [#768](https://github.com/comonadhq/sumdoor/pull/768) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-380 | The API accepts a DCR registration for 90 days from `private.oauth_clients.created_at`. The API clock measures UTC milliseconds. Token rotation cannot extend the period. Expiry blocks new grants and tokens. Replay and reuse still revoke the grant. The token holder can revoke with a matching client ID or without an ID. Static clients keep their registration. | 2026-12-30 | session B25/S1 | ADR 0011 D3 and `apps/api/src/services/access/oauth.ts` | B25/S1 |
