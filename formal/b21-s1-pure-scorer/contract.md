# B21/S1 Duplicate scoring

- [criterion:B21-ORDER] Check the Space, Account, currency and visibility first. A stable Provider ID takes priority over an advertised bank reference. Both take priority over pending links and review.
- [criterion:B21-CARRY] Match the named predecessor first. For an unlinked pair, use Effective dates and compare descriptors after removing prefixes. Reserve both rows. Send ties and changed amounts to review.
- [criterion:B21-REVIEW] Only a proposal can enter the duplicate queue. Return the same ordered IDs, tier, score and evidence for both input orders. Require equal signed amounts within three booked days. A Provider flag precedes the fingerprint. A fuzzy score must reach 0.6 before rounding.
- [criterion:B21-EVAL] Replay the P8 labels in both orders. Measure precision and recall separately for each tier. Fail if a group is empty or a floor fails.
- [criterion:B21-PURE] Keep fixture reads and the clock outside the scorer. Reject an I/O import in the matching package.

The model compares two input orders. It varies the booked and Effective date gaps independently at the three-day boundary.
A card purchase can grow by 25 percent. A change of 26 percent fails the rule.
The model uses similarity in thousandths. A mutation lowers the floor to admit 599 and must violate ReviewFloor.
The assignment step compares the best match with an equal or weaker rival. Tests cover the full ranking and multiple rows.
