# Extraction keeps valid evidence

B19/S4b (#443) implements DS-373 under ADR 0010 D4.

- [criterion:CASCADE-ACCESS] The job verifies the Space before it reads the original. A refusal preserves the original for retry. Only the same Space can read an earlier invoice.
- [criterion:CASCADE-FIELDS] A score of 69 starts a second pass. A score of 70 skips it. A valid field survives a missing or invalid answer. The retry asks only for gaps. Checks flag conflicts and repair gaps only when the arithmetic gives an exact answer. Replay must meet each reviewed field minimum.
- [criterion:CASCADE-COMMIT] The job saves the fields, lines and audit in one transaction before it publishes the event. Repeated delivery adds no event or Transaction.

The model follows one field on one document and one extraction key. Each answer can be valid, invalid or missing. A failure before commit can restart the job. A second writer can try the same commit after publication.

The negative run replaces a valid first answer with an invalid second answer. This violates `KeepValid`.
Tests cover confidence, tax arithmetic, concurrent writes, the PDF fallback and the actual database roles. The model omits network timing and consumer behaviour. Replay does not measure live accuracy.
