# B14/S5 Rules

- [criterion:B14-ORDER] The first active match on the Effective date wins, even when the User locked every action.
- [criterion:B14-PROTECTED] A Rule leaves a held Transaction unchanged. A lock prevents a write to that field and permits changes to other fields.
- [criterion:B14-REVISION] Request and apply both require the same Space, Rule order, definition and target versions as preview.
- [criterion:B14-RUN] The request starts one run. The job commits the changes with one audit. A failure leaves no partial write. Delivery can repeat.
- [criterion:B14-INVERSE] Undo restores the changed fields together. A later edit prevents Undo.

The model follows one field on one target. The earlier match, lock and hold vary independently.
A change before commit can invalidate the preview. A later edit takes precedence over Undo.
