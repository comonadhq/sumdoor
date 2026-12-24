# Pending register rows — `alex/b10-s3-derive-flow-type`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B10 | in progress (S3) — [#564](https://github.com/comonadhq/sumdoor/pull/564) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-246 | **Only an institution fee gives the fee signal of ADR 0013 D4 row 3, so `service_fee` and `loans` leave it.** This row settles `DS-244`. The [Salt Edge v6 reference](https://docs.saltedge.com/v6/api_reference), read on 2026-12-24, describes `fees_and_charges.provider_fee` as "Banking fees". It describes `service_fee` as "Photo studio services; laundry; repairs and restoration", and `loans` as "Money lending". The signal is now Plaid `BANK_FEES_*`, Salt Edge `mode = fee` and `fees_and_charges.provider_fee`. A tax code never gives it, also with `mode = fee`. No map row changes. `service_fee` keeps `laundry-repairs`. `loans` keeps `fees-interest`, so its outflow is still `fees_interest` by row 6, and a User can now move it to a Category with `loan_principal`. An inflow with the code `loans` is `income` by row 7, as a Plaid `LOAN_DISBURSEMENTS_*` inflow is, until B14 pairs it or the User sets an override. The parent code `gambling` is no fee signal. T3 (#127) is open, so no answer shows yet that a Transaction can carry a parent alone. B10/S5 adds the code and its map row to the Category `gambling` when T3 shows it. | 2026-12-24 | session B10/S3 | `packages/categories/src/flow-type.ts`; ADR 0013 D4 `Amended` block; `model.md` §4.2 | B10/S3; B10/S5, T3 |
| DS-247 | **The refund hook changes only a `standard` row, and it takes a day count.** ADR 0013 D5 excludes only a `cc_payment` leg. Read word for word, it makes the positive leg of a `loan_payment` or a `balance_transfer` on a liability Account a refund. So `isRefund()` gives false for each Kind other than `standard` and `refund`, also for `adjustment`. A row that is a `refund` already gets the same test, so a second run on the same facts gives the same answer. The facts can change, for example after a correction of the Merchant. When `isRefund()` then gives false for a `refund` row, B14/S4 sets `kind` back to `standard` and derives the Flow type again. It keeps `kind` only when `locked_fields` names `kind`. `daysSinceMerchantOutflow` is the number of days from the latest earlier outflow at the same Merchant in the Space to this row, or null when there is none. The hook holds the limit of 180 days as `REFUND_WINDOW_DAYS`, and day 180 is inside. B14/S4 runs the lookup. | 2026-12-24 | session B10/S3 | `packages/categories/src/refund-hook.ts`; ADR 0013 D5 `Amended` block; `model.md` §3 (I6) | B10/S3; B14/S4 |
