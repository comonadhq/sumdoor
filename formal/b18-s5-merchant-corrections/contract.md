# B18/S5 Merchant corrections

- `[criterion:B18-DIRECTORY]` Search and duplicate detection return only approved Merchants. Only the owner sees private names and logos.
- `[criterion:B18-CORRECTION]` A correction locks the Merchant and its source. Derived values keep their locks. Undo restores the previous values, locks and Space alias together.
- `[criterion:B18-SUBMISSION]` Only explicit consent sends a proposal to review. A proposal contains the normalised description, name and optional domain. The proposed name takes no lock.
- `[criterion:B18-ADMISSION]` Two calls compete for the last place. At most one succeeds. Each Door returns the reason, count, date and delay on quota refusal.
- `[criterion:B18-VAULT-UPLOAD]` Only an upload from the same Space permits a temporary read and removal. A failed write keeps the previous logo.

The model examines both call orders. The tests check the actual dates, numbers, file formats and four Doors.
