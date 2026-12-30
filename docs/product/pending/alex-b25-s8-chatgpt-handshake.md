# Pending register rows for `alex/b25-s8-chatgpt-handshake`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B25 | in progress (S1, S2, S7 and S8) · [#773](https://github.com/comonadhq/sumdoor/pull/773) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-383 | The ChatGPT profile uses public DCR, `token_endpoint_auth_method=none` and PKCE S256. One ASCII space separates Scopes in `profile.read accounts.read profile.write`. The query encodes each space as `+`. The local API returned `2025-11-25` for simulated ChatGPT, Claude.ai and CLI loopback clients. Claude Code used `2026-07-28` through discovery. S8 observed no hosted revision. B33 retains the legacy decision. | 2026-12-30 | session B25/S8 | ADR 0011 D6 and `tooling/contract/mcp-handshake.test.ts` | B25/S8 |
