# Pending register rows for `alex/b19-s5-matching-scorer`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S5) · [#711](https://github.com/comonadhq/sumdoor/pull/711) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-374 | **Score each Inbox pair in thousandths.** Version 1 uses lowercase NFKD tokens without combining marks or trailing company suffixes from `COMPANY_SUFFIXES`. Joined equality scores 1000. Whole token containment scores 850. A first token prefix of at least four characters scores 650. An active alias establishes a known Merchant and raises the name score to at least 950. Measure the gap against the document magnitude. Accept exact VAT ratios of 5, 7, 10, 19, 20, 21 and 23 percent in either direction for one currency. Across currencies omit VAT and halve band widths from 1000 major units of the converted document total. Withhold suggestions without comparable amounts. Payments up to 90 days before the invoice date score 850. Earlier payments score 100. Invoice windows run from issue through each Net term plus three days. Use the first window that fits. Scores descend from 990 through 950, 900 and 800 to 700. For exact amounts require name 650 and date 850 for a floor of 920. With name 650 and date 700 use 850. Otherwise use 780. Apply the stale factor at date score 100, including missing dates. Round confidence once after the factors, with ties to even. Subtract the latest decline penalty for the name pair. It falls linearly from 350 to 0 over 45 days. Round to even. Two later confirmations cancel it. Sort by descending confidence then ascending ID. Require all 27 reviewed pairs and 1000 each for precision, recall and F1. Keep auto-match off. | 2026-12-29 | session B19/S5 | `docs/product/blocks/B19.md`, `packages/inbox/src/thresholds.ts`, `packages/inbox/goldens/profile.json` | B19/S5 |
