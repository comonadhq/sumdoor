# B05/S6 Change Proof Contract — Developer Credentials and Privileged Audit Refusal

## Domain boundaries

- **Context:** Access & Agentic (`developer.*` Portal-only Doors, `privilegedProcedure` DS-8 commit refusal, `afterMutation`, and Settings > Developer UI).
- **Preconditions:**
  - `privilegedProcedure` mutations admit only a signed-in User principal at `aal2` (`CAPABILITY_REQUIRED` otherwise) and require `onboarded_at IS NOT NULL`.
  - Every `developer.*` query and mutation filters strictly by `(space_id = principal.spaceId, user_id = principal.userId)` and rejects API key / OAuth bearers via DS-16 (`SCOPE_REQUIRED`).
  - API keys mint 32 random bytes prefixed `nech_pat_`, store only `sha256` `hash`, `prefix`, and 4-char `hint`, and expand grantable scopes while excluding non-grantable scopes (`merchants.admin`, `markets.admin`, `profile.delete`, `billing.write`).
- **Invariants checked by TLC (`DeveloperCredentials.tla`):**
  1. `NoUnauditedCommit`: no `privilegedProcedure` write commits without an `afterMutation` audit row (`DS-8`).
  2. `RevokedNeverCached`: revoking a key or OAuth client immediately evicts its credential hash from the principal cache.
  3. `SecretNeverVisibleWhenRevoked`: the show-once secret is never exposed after dismissal or revocation.
  4. `NoForeignCredentialAccess`: neither another User nor a Platform Admin reads or revokes another Space's credentials.
  5. `Aal2RequiredForPrivilegedWrite`: no privileged mutation executes at `aal1`.
- **Negative control:** dropping the `txAudited` guard on `CommitCreateKey` violates `NoUnauditedCommit`.
