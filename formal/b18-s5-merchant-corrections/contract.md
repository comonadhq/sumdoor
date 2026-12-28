# B18/S5 Merchant corrections

- `[criterion:B18-DIRECTORY]` Search and duplicate detection return only approved Merchants. Only the owner sees private names and logos. Transaction search matches a private name only when the name has no lock.
- `[criterion:B18-CORRECTION]` A correction locks the Merchant and its source. Derived values keep their locks. A replacement without a single country clears unlocked evidence from the previous Merchant. Undo follows the order of alias writes even when Activities arrive out of order. Undo restores the previous values, locks and Space alias together.
- `[criterion:B18-SUBMISSION]` Only explicit consent sends a proposal to review. A proposal contains the normalised description, name and optional domain. The proposed name takes no lock.
- `[criterion:B18-ADMISSION]` Two calls compete for the last place. At most one succeeds. Each Door returns the reason, count, date and delay on quota refusal.
- `[criterion:B18-VAULT-UPLOAD]` Only an upload from the same Space permits a temporary read and removal. Each upload has its own path. A failed write removes only its own upload, even if another replacement has already committed.

The model examines both call orders. The tests check the actual dates, numbers, file formats and four Doors.
