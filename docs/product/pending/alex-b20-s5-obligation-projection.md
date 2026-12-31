# Pending register rows · `alex/b20-s5-obligation-projection`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S5) — [#795](https://github.com/comonadhq/sumdoor/pull/795) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-333 | Project one debit per Space, target Account, cadence, currency and due date. Keep the stored override, skip and payment link. Prefer the eligible series over a matching schedule. Use the slot margins of 2, 5, 10, 30 and 60 days by cadence in `docs/product/blocks/B20.md`. A hint adds no debit. Count overdue bills until payment or skip. Transfers reduce cash on the paying Account and add no committed spend. Apply income before bills on the same day. A balance equal to the amount due covers it. | 2026-12-30 | session B20/S5 | `docs/product/blocks/B20.md` and `docs/product/domain/events.md` §2.6 | B20/S5 |
