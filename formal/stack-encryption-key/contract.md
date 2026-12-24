# Change proof contract: the encryption key of a local stack

`SUMDOOR_ENCRYPTION_KEY` signs Confirm tokens and encrypts Provider credentials in the Fly API.
ADR 0005 D6 gives a local `.env` a random value for each worktree.
Source: issue #572 and `docs/DEPLOYMENT.md` §5.5.

- `[criterion:KEY-FORMAT]` `generateEncryptionKey` returns 32 random bytes as 64 lowercase hex characters.
- `[criterion:LANE-KEY]` `renderEnv` writes one generated key into the `.env` of a lane. A second render writes a different key.
- `[criterion:BOOTSTRAP-FILL]` `bootstrapEntries` adds a generated key when `.env` has no key or a blank key. `dev-bootstrap` then moves no file aside.
- `[criterion:BOOTSTRAP-KEEP]` `bootstrapEntries` leaves a key that `.env` holds, in each form that Bun loads.

`RenderLane` corresponds to `renderEnv`. `BootstrapFill` and `BootstrapKeep` correspond to the two branches of `bootstrapEntries`.
`EditByHand` represents a User who removes or clears the key.
The model numbers the keys. Its counter represents a generator that never repeats a value.
`TypeOK`, `ToolAlwaysLeavesKey`, `RenderTakesFreshKey` and `BootstrapKeepsHeldKey` hold for four keys.
The negative control replaces the held key in `BootstrapKeep`, and it must violate `BootstrapKeepsHeldKey`.

The model does not examine the entropy of `randomBytes`, the `.env` parser or file writes.
It has no liveness claim.
