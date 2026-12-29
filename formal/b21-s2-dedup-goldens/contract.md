# B21/S2 Duplicate evaluation

- [criterion:B21-INPUTS] Validate each set of labels before scoring. Require distinct IDs, both tiers and a negative control. Reject unsafe controls and invalid thresholds.
- [criterion:B21-PAIRS] Keep the 22 P8 labels. Add 13 controls from the schema alone. Use booked dates for both tiers when Effective dates differ.
- [criterion:B21-QUALITY] Count every pair once per tier. Precision and recall must each reach 0.95 in each tier. Fail the command if either tier misses a floor.
- [criterion:B21-OUTPUT] Report the same counts and scores on each run. Report failed cases by ID alone. Any difference from the labels fails the replay.

The model varies predictions for one exact pair, one fuzzy pair and one negative control.
Each tier can have 0, 18 or 19 additional correct predictions. One error in 20 reaches the floor.
The model checks each ratio by counting the 19 hits needed for each error.
The mutation lets one ratio pass for both. A false positive or a miss must expose the defect.
