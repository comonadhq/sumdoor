# B18/S6 Merchant governance

- `[criterion:B18-ACCESS]` The reviewer needs a User session at AAL2 and the governance capability on every Door. The five writes also need confirmation. The admin pages check access before they read data.
- `[criterion:B18-PRIVACY]` Count distinct Spaces for each name and domain. Hide counts below three and all Space IDs. Mark submitted text as untrusted. Keep the human ID in the private audit.
- `[criterion:B18-DECISION]` Approval saves the global alias before the decision clears evidence. Rejection clears it too. A public upload needs permission. Erasure clears identifying fields and keeps the IDs that prevent reimport.
- `[criterion:B18-DELIVERY]` Only the submitter gets the decision notice. A takedown or lift refreshes only affected Spaces after commit. Rollback sends nothing. A takedown preserves private images and produces no Activity.
- `[criterion:B18-FOLLOWERS]` A rename respects name locks and private names. Fly reads a decision by ID. Only changed rows produce Activity, including across a page boundary and on replay.

The model uses three Spaces. The first submitted the proposal and the third has no link to the Merchant. The tests check the real roles, transports, storage, batch size and browser behaviour.
