# B05/S5 Contract — Strict Four-Door Parity, `@sumdoor/cli`, and Connector Handshake

## Domain boundaries

- **Context:** Agentic surface (`docs/product/glossary.md`).
- **Criteria:**
  - `[criterion:B05-PARITY-DOORS]`: `evaluateDoorParity` classifies every procedure into `all doors`, `recorded`, `rest only`, `no cli`, `forbidden door`, or `gap`, enforces static I13 rules, and snapshots Space-state opt-out sets (`ParityVerdictSound`).
  - `[criterion:B05-CLI-LOOPBACK]`: Loopback `sumdoor auth login` writes credentials to `~/.config/sumdoor/config.json` (mode `0600`) only when the callback returns a matching `state`, carries no `error`, and completes before timeout (`NoTokenStoredOnInvalidCallback`), and refreshes expired OAuth access tokens before any `/v1` call (`NoExpiredTokenSent`).
  - `[criterion:B05-MCP-CONTRACT]`: Claude Code (`2026-07-28`), Claude.ai (`2025-11-25` legacy stateless), and CLI loopback complete 401 `resource_metadata` discovery, DCR, PKCE S256 consent, token exchange, and scope-filtered tool/profile execution.
