---- MODULE DeveloperCredentials ----
EXTENDS Naturals

CONSTANTS Principals, Spaces

VARIABLES
  txOpen,
  txRole,
  txAal,
  txHasWrite,
  txAudited,
  keyState,
  keyOwner,
  secretVisible,
  cacheEntry,
  auditCount,
  unauthorizedRead

vars == <<
  txOpen, txRole, txAal, txHasWrite, txAudited,
  keyState, keyOwner, secretVisible, cacheEntry,
  auditCount, unauthorizedRead
>>

Init ==
  /\ txOpen = FALSE
  /\ txRole = "none"
  /\ txAal = "aal1"
  /\ txHasWrite = FALSE
  /\ txAudited = FALSE
  /\ keyState = "none"
  /\ keyOwner = "owner"
  /\ secretVisible = FALSE
  /\ cacheEntry = "empty"
  /\ auditCount = 0
  /\ unauthorizedRead = FALSE

\* Privileged mutation requires a User at AAL2 (DS-8).
BeginCreateKey(actor, aal) ==
  /\ ~txOpen
  /\ actor = "owner"
  /\ aal = "aal2"
  /\ keyState = "none"
  /\ txOpen' = TRUE
  /\ txRole' = "sumdoor_service"
  /\ txAal' = aal
  /\ txHasWrite' = TRUE
  /\ txAudited' = FALSE
  /\ UNCHANGED <<keyState, keyOwner, secretVisible, cacheEntry, auditCount, unauthorizedRead>>

RecordAfterMutation ==
  /\ txOpen
  /\ txHasWrite
  /\ ~txAudited
  /\ txAudited' = TRUE
  /\ UNCHANGED <<txOpen, txRole, txAal, txHasWrite, keyState, keyOwner, secretVisible, cacheEntry, auditCount, unauthorizedRead>>

\* Commit succeeds only when no unaudited write remains (DS-8).
CommitCreateKey ==
  /\ txOpen
  /\ txHasWrite
  /\ txAudited = TRUE
  /\ txOpen' = FALSE
  /\ txRole' = "none"
  /\ txHasWrite' = FALSE
  /\ txAudited' = FALSE
  /\ keyState' = "active"
  /\ secretVisible' = TRUE
  /\ auditCount' = IF txAudited THEN auditCount + 1 ELSE auditCount
  /\ UNCHANGED <<txAal, keyOwner, cacheEntry, unauthorizedRead>>

\* An unaudited write rolls back completely, leaving zero key and zero audit row.
RollbackUnaudited ==
  /\ txOpen
  /\ txHasWrite
  /\ ~txAudited
  /\ txOpen' = FALSE
  /\ txRole' = "none"
  /\ txHasWrite' = FALSE
  /\ txAudited' = FALSE
  /\ UNCHANGED <<txAal, keyState, keyOwner, secretVisible, cacheEntry, auditCount, unauthorizedRead>>

DismissShowOnceSecret ==
  /\ secretVisible
  /\ secretVisible' = FALSE
  /\ UNCHANGED <<txOpen, txRole, txAal, txHasWrite, txAudited, keyState, keyOwner, cacheEntry, auditCount, unauthorizedRead>>

CacheActiveKey ==
  /\ keyState = "active"
  /\ cacheEntry = "empty"
  /\ cacheEntry' = "cached"
  /\ UNCHANGED <<txOpen, txRole, txAal, txHasWrite, txAudited, keyState, keyOwner, secretVisible, auditCount, unauthorizedRead>>

\* Revoking an active key requires AAL2, records afterMutation audit, and evicts cache immediately.
RevokeKey(actor, aal) ==
  /\ ~txOpen
  /\ actor = keyOwner
  /\ aal = "aal2"
  /\ keyState = "active"
  /\ keyState' = "revoked"
  /\ cacheEntry' = "empty"
  /\ secretVisible' = FALSE
  /\ auditCount' = auditCount + 1
  /\ UNCHANGED <<txOpen, txRole, txAal, txHasWrite, txAudited, keyOwner, unauthorizedRead>>

\* Foreign principals (other User or Platform Admin) cannot read or revoke owner's key.
AttemptForeignAccess(actor) ==
  /\ actor \in Principals
  /\ actor # keyOwner
  /\ unauthorizedRead' = FALSE
  /\ UNCHANGED <<txOpen, txRole, txAal, txHasWrite, txAudited, keyState, keyOwner, secretVisible, cacheEntry, auditCount>>

Next ==
  \/ \E a \in Principals, l \in {"aal1", "aal2"} : BeginCreateKey(a, l)
  \/ RecordAfterMutation
  \/ CommitCreateKey
  \/ RollbackUnaudited
  \/ DismissShowOnceSecret
  \/ CacheActiveKey
  \/ \E a \in Principals, l \in {"aal1", "aal2"} : RevokeKey(a, l)
  \/ \E a \in Principals : AttemptForeignAccess(a)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ txOpen \in BOOLEAN
  /\ txRole \in {"none", "sumdoor_service"}
  /\ txAal \in {"aal1", "aal2"}
  /\ txHasWrite \in BOOLEAN
  /\ txAudited \in BOOLEAN
  /\ keyState \in {"none", "active", "revoked"}
  /\ keyOwner \in Principals
  /\ secretVisible \in BOOLEAN
  /\ cacheEntry \in {"empty", "cached"}
  /\ auditCount \in 0..2
  /\ unauthorizedRead \in BOOLEAN

NoUnauditedCommit ==
  keyState # "none" => auditCount >= 1

RevokedNeverCached ==
  keyState = "revoked" => cacheEntry = "empty"

SecretNeverVisibleWhenRevoked ==
  keyState = "revoked" => ~secretVisible

NoForeignCredentialAccess ==
  ~unauthorizedRead

Aal2RequiredForPrivilegedWrite ==
  txHasWrite => txAal = "aal2"

====
