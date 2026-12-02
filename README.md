# Sumdoor

**What:** Sumdoor (sumdoor.com) is personal finance, agent-native — single-user, multi-currency, multi-market — operated by Comonad Limited (UK): bank and card Accounts from Salt Edge and Plaid, CSV and manual import, one ledger in bigint minor units, a Sankey allocation view, a bills calendar, envelope budgets per currency, a payoff planner, net worth, a reconcile queue and a chat-first home; every capability is one Door on the dashboard (tRPC), REST `/v1`, MCP and the `sumdoor` CLI. **Why:** this repository is built by short agent sessions that start cold, so the spec of record lives here, beside the code it governs, and nothing a session needs lives only in a transcript. **How:** start at [`AGENTS.md`](./AGENTS.md) (`CLAUDE.md` is its symlink), then [`docs/product/README.md`](./docs/product/README.md) — the index of the programme, sessions, glossary, domain model and block briefs — then the brief you were handed in [`docs/product/blocks/`](./docs/product/blocks/).

| Need | Read |
|---|---|
| Start here: commands, ports, standing rules | [`AGENTS.md`](./AGENTS.md) |
| Spec-of-record index | [`docs/product/README.md`](./docs/product/README.md) |
| Waves, block ledger, milestones | [`docs/product/programme.md`](./docs/product/programme.md) |
| How to run one session | [`docs/product/sessions.md`](./docs/product/sessions.md) |
| Settled decisions (`DZ-n`; `DZ-1`…`DZ-72` mirror `D1`–`D72`) and session decisions (`DS-n`) | [`docs/product/decision-log.md`](./docs/product/decision-log.md) |
| Architecture decisions | [`docs/adr/README.md`](./docs/adr/README.md) |
| How PRs are reviewed | [`REVIEW.md`](./REVIEW.md) |
| Deploy and operate | [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) · [`docs/RUNBOOK.md`](./docs/RUNBOOK.md) |
| Licence | [`LICENSE`](./LICENSE) (`AGPL-3.0`) · [`packages/cli/LICENSE`](./packages/cli/LICENSE) (`MIT`) |
| Ownership, third-party notices, licence policy | [`NOTICE.md`](./NOTICE.md) |

## Licence

Sumdoor is licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0`)** — see [`LICENSE`](./LICENSE). Separate commercial licences for commercial deployments are available from Comonad Limited (ADR 0030, DZ-102). `@sumdoor/cli` (`packages/cli`) is licensed under the **MIT License** — see [`packages/cli/LICENSE`](./packages/cli/LICENSE). Third-party notices and the permissive dependency licence policy live in [`NOTICE.md`](./NOTICE.md).

GitHub issues on `comonadhq/sumdoor` are the only register: the wayfinder map is the issue labelled `wayfinder:map`, blocks are milestones, sessions are issues labelled `block:B<nn>`. The repository was reset on 2026-10-08; its earlier contents are unrelated to this product.
