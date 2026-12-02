# 0030 — Sumdoor is licensed under AGPL-3.0 with optional commercial licensing from Comonad Limited; `@sumdoor/cli` stays MIT and third-party dependencies stay permissive

- **Status:** Accepted · docs PR
- **Date:** 2026-12-02
- **Deciders:** Alex (owner)
- **Implements:** DZ-102
- **Amends:** 0020 — ADR 0020 D9 (the repository is licensed under GNU Affero General Public License v3.0 (`AGPL-3.0`) with separate commercial licensing from Comonad Limited instead of closed all-rights-reserved; `@sumdoor/cli` stays MIT and hosted Plans, export on every Plan and the 90-day shutdown notice stay unchanged); 0001 — ADR 0001 D3 (`NOTICE.md` §1 Ownership licence row; ADR 0001 D4's permissive third-party dependency allowlist stays unchanged so commercial dual licensing remains viable)
- **Builds on:** 0001, 0010, 0020
- **Context:** — (programme-wide; Platform owns `NOTICE.md`)

## Context

**What:** the open-source licence on the Sumdoor repository, how it pairs with commercial licensing from Comonad Limited, what stays unchanged for `@sumdoor/cli` and hosted Plans, and why third-party dependencies remain strictly permissive. **Why:** ADR 0020 D9 and `NOTICE.md` §1 held the repository closed with all rights reserved and no public licence; publishing the repository requires an explicit root `LICENSE` and consistent records across `NOTICE.md`, `README.md`, `AGENTS.md` and `docs/product/decision-log.md`, and ADR 0001 already carries a `Landed:` line so ADR 0010 D6 records this change in a new ADR instead of rewriting old records in place. **How:** root `LICENSE` carries the verbatim GNU Affero General Public License v3.0 (`AGPL-3.0`) under Comonad Limited's copyright, `NOTICE.md` §1 and `README.md` document `AGPL-3.0` alongside separate commercial licensing, `packages/cli/LICENSE` stays MIT, and `tooling/licenses.ts` continues to admit only permissive third-party dependencies.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| Root `LICENSE` was absent and `NOTICE.md` §1 stated no public licence applies (D9, DZ-79, ADR 0020 D9) | `NOTICE.md:11`; `docs/adr/0020-paid-plans-stripe-billing-price-lock-hosted-only.md:106` | root `LICENSE` and `NOTICE.md` §1 are updated under §D1 |
| `packages/cli` already declares `"license": "MIT"` and ships `packages/cli/LICENSE` | `packages/cli/package.json:5`; `packages/cli/LICENSE:1` | `@sumdoor/cli` stays MIT with no packaging change (§D2) |
| `tooling/licenses.ts` skips Sumdoor's own packages and enforces a permissive allowlist over every resolved third-party dependency in `bun.lock` | `tooling/licenses.ts:317`; `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:53` | keeping ADR 0001 D4 unchanged preserves Comonad Limited's ability to grant commercial licences alongside `AGPL-3.0` (§D3) |
| ADR 0001 carries a `Landed:` line from B01 and B03 | `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:11` | ADR 0010 D6 requires a new amending ADR rather than rewriting ADR 0001 in place |
| GNU Affero General Public License v3.0 requires network-service source disclosure for modified versions while allowing the sole copyright holder to grant separate commercial licences | [SPDX AGPL-3.0-only](https://spdx.org/licenses/AGPL-3.0-only.html) | root `LICENSE` carries the verbatim `AGPL-3.0` text (§D1) |

Decision sentences (DZ-102): "Publish Sumdoor under GNU Affero General Public License v3.0 (`AGPL-3.0`) with optional commercial licensing from Comonad Limited. Keep `@sumdoor/cli` under MIT in `packages/cli/LICENSE`. Keep ADR 0001 D4's permissive third-party dependency allowlist unchanged so Comonad Limited retains the right to offer commercial licences alongside `AGPL-3.0`. Hosted Plans, Stripe Billing, export on every Plan and the 90-day shutdown notice remain unchanged."

## Decisions

### D1 — The repository is licensed under AGPL-3.0 with optional commercial licensing

Implements DZ-102; amends D9, DZ-79, ADR 0020 D9 and ADR 0001 D3. Root `LICENSE` carries `Copyright (c) 2026 Comonad Limited.` followed by the verbatim GNU Affero General Public License v3.0 (`AGPL-3.0`) text. Anyone may use, copy, modify and run Sumdoor under the terms of `AGPL-3.0`, including its section 13 network-interaction source obligation. Parties that require commercial terms outside `AGPL-3.0` may obtain a separate commercial licence directly from Comonad Limited. `NOTICE.md` §1, `README.md`, `AGENTS.md` §6 and `docs/product/decision-log.md` record this dual-licence posture.

### D2 — `@sumdoor/cli` remains MIT and hosted Plan guarantees remain unchanged

Implements DZ-102; preserves the non-licence clauses of ADR 0020 D9. `packages/cli` continues to publish `"license": "MIT"` with its own `packages/cli/LICENSE` file and isolated package bundle tested by `packages/cli/src/cli.test.ts` (and `packages/cli/src/__tests__/pack.test.ts` once B34 lands). Comonad Limited continues to operate the hosted Sumdoor service under its own Provider contracts, agent listings and Stripe Billing Plans (ADR 0020 D1–D8, D10); export on every Plan (`lapsed` included) and at least 90 days' shutdown notice with pro-rata refunds remain unchanged.

### D3 — Third-party dependencies remain strictly permissive under ADR 0001 D4

Implements DZ-102; preserves ADR 0001 D4 and ADR 0024. Publishing the repository under `AGPL-3.0` does not relax `tooling/licenses.ts` or `NOTICE.md` §4. Every resolved third-party dependency in `bun.lock` and every vendored component row must stay on ADR 0001 D4's permissive allowlist (with exceptions approved only under ADR 0024), and the GPL, LGPL, AGPL, SSPL and BUSL families remain refused and never excepted for third-party dependencies. Keeping third-party dependencies copyleft-free is required so Comonad Limited can continue offering commercial licences outside `AGPL-3.0`.

## Consequences

- Easier: the repository carries a clear, standard SPDX licence (`AGPL-3.0`) recognised by GitHub, while Comonad Limited retains commercial licensing rights and hosted-service differentiation.
- Harder: any external contribution merged into `main` must preserve Comonad Limited's commercial licensing rights (such as through a contributor licence agreement before accepting third-party PRs).
- Forbidden: relaxing `tooling/licenses.ts` to allow copyleft third-party dependencies; removing `packages/cli/LICENSE` or changing `@sumdoor/cli` off `MIT`; editing the verbatim GNU AGPL-3.0 text in root `LICENSE`.
- Migrations: none.
- Tests that prove it: `tooling/licenses.test.ts` (third-party allowlist and `NOTICE.md` §2.2), `tooling/never-name.test.ts` (Sumdoor-only naming across root `LICENSE` and docs), `tooling/docs-check.test.ts` (`adr index`, `adr headers`, `adr citations`, `decision-log`, `agents-md`, `forbidden-words`), `packages/cli/src/cli.test.ts` (`npm pack` verification for `@sumdoor/cli`, plus `packages/cli/src/__tests__/pack.test.ts` in B34).

## Alternatives considered

- **Keep the repository closed with all rights reserved.** Rejected: incompatible with making `comonadhq/sumdoor` public under a clear open-source licence.
- **License the whole repository under MIT or Apache-2.0.** Rejected: permissive licensing allows commercial hosted forks without reciprocating modifications under section 13 of `AGPL-3.0`.
- **Relax ADR 0001 D4 to allow GPL or AGPL third-party dependencies.** Rejected: third-party copyleft dependencies would prevent Comonad Limited from granting commercial licences outside `AGPL-3.0`.
