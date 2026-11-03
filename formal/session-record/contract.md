# Session record consistency

The spine owns Session log validation under ADR 0010 D6 and D7.
Source: `docs/product/sessions.md` §8 and DS-126.

[criterion:S0-history] A merged Session records the London date of its actual squash.
[criterion:S0-pending] An unmerged final Session row records no merge date.
[criterion:S0-live] The current document tree agrees with actual commit subjects and committer dates.

The selected record is B03/S1, PR #296.
Its first work date remains 2026-10-21.
Squash `cb055cca88594da661966af88db6db3e184e0148` has committer time `2026-11-03T19:28:20Z`.
GitHub records merge time `2026-11-03T19:28:21Z`.
Both yield 2026-11-03 in Europe/London.

`checkSessionLog` is the existing pure arrow from `Docs` and readonly `Commit` records to ordered diagnostics.
It performs no I/O. `readTree` and `readLog` supply its inputs separately.
Equality means structural equality of diagnostic strings.
No custom composition, functor, or monad is introduced.
The existing typed witness is `tooling/ledger.test.ts`, compiled by the normal tooling typecheck.
Its controls execute through `bun run docs:check`.

`Validate` abstracts only the date consistency branch after parsing one final Session row and selecting its matching history.
A merged input requires the actual date. An unmerged input requires the absent-date value.
`ExactConsistency` requires acceptance exactly when that predicate holds.
The model selects both merge states and absent, actual, or wrong recorded dates.
The wrong date represents every unequal date. The finite model has no fairness claim.
It assumes correct parsing, PR identity, unique history, and London conversion.
Existing ledger controls separately exercise parsing and London conversion.
It does not model all ledger diagnostics or authenticate external history.

The negative control changes `Validate` to accept every record.
It must violate `ExactConsistency` with a counterexample.
The unchanged model must pass again with equal state counts.
The source inventories in the matrix remain independent of its links.

The product change replaces only the absent merge date in B03's S1 log row.
All other B03 bytes, decisions, checkboxes, Session boundaries, and programme totals remain preserved.
The manifest and new formal files bind this selected claim.
The ADR addition explains correspondence and preserves earlier adoption and B03 explanations.
Test changes add control markers to existing cases only.
The abstraction hides comparison details and requires callers to supply authentic parsed history.
Deleting the validator would duplicate this rule in its callers.
A new runtime wrapper or duplicate test would add no useful rule.
No model result grants readiness, Shipping, or merge authority.
