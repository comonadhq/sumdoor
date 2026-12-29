# Inbox matching keeps score and eligibility separate

B19/S5 (#444) records DS-374 under ADR 0010 D4.

- [criterion:INBOX-SIGNALS] Each pair yields four integer signals and a bounded confidence. Apply the exact amount floor and factors before the decline penalty. Rank equal scores by ID.
- [criterion:INBOX-ELIGIBILITY] Withhold the suggestion when amounts lack a common basis. A high score cannot supply a missing FX rate. The floor admits a proposal only. No score attaches a document.
- [criterion:INBOX-EVAL] Require the reviewed corpus digest, threshold version, reviewer, predictions and minima. A false or missed match fails the run. All three metrics must reach 1000 on the frozen pairs.

The model starts with the rounded score before the penalty. It examines one pair at representative scores and floors.
The verification step treats an intact profile and a correct label as necessary for a pass.

The negative run lets a pair without a rate reach the suggestion floor. It violates `WithholdMissing`.
The tests cover the curves, rank order, file checks and metric arithmetic. The synthetic results describe only these pairs.
