# Wave window lead time

The spine owns the wave Windows of `docs/product/programme.md` §2 (DZ-83, DZ-93).
Source: `programme.md` §2, `sessions.md` §1 item 2 and the B03 Contracts row "Docs legs (S1)".

[criterion:W-live] The current document tree has no stub brief within 5 working days of its wave's forecast start.
[criterion:W-boundary] A stub reds when its wave starts in 5 working days or fewer.
[criterion:W-ahead] A full brief, and a stub whose wave starts in 6 or more working days, pass.

The change re-dates the forecast starts of W1 to W5 and adds DZ-93.
W1 starts 2026-11-23, W2 2026-12-29, W3 2027-01-25, W4 2027-02-16 and W5 2027-04-02.
On 2026-11-14 the W2 stubs B14 to B19 are 30 working days from their wave.
The committed exits and the Date column of §4 do not change. Decision #455 owns them.

`checkBriefShape` is the existing pure arrow from `Docs` and a date to ordered diagnostics.
It does no I/O. `readTree` and the clock supply its inputs separately.
Equality means structural equality of the diagnostic strings.
This change adds no custom composition, functor or monad.

The typed witness is `tooling/docs-check.test.ts`, compiled by the tooling typecheck.
Its controls run through `bun run docs:check`.

`Validate` abstracts only the stub window branch after the parse of one brief and its wave start.
The leg refuses a stub within `Lead` working days of its wave start. Every other input is clear.
`ExactWindow` requires acceptance exactly when that predicate holds.

The model selects full briefs and stubs, with 3, 5, 6 and 30 working days to the wave start.
Three is inside the window, 5 is the boundary, 6 is the first clear day and 30 is the live W2 case.
The finite model has no fairness claim.
It assumes a correct parse, wave lookup and working-day count.
The calendar and ledger controls check those separately.

The negative control changes `Validate` to accept every brief.
It must violate `ExactWindow` with a counterexample.
The unchanged model must pass again with equal state counts.

The product change edits only five Window start dates, one note and the four stub deadlines of the B07–B13 row in `programme.md` §2.
It adds one DZ row. It keeps every other byte of both files.
Test changes add control markers to three existing cases only.
No model result grants readiness, Shipping or merge authority.
