---- MODULE CachePolicy ----
EXTENDS Naturals

VARIABLES hasSecret, pinnedSha, bloblessClone, lockfileKeyed, admitted

vars == <<hasSecret, pinnedSha, bloblessClone, lockfileKeyed, admitted>>

TypeOK ==
  /\ hasSecret \in BOOLEAN
  /\ pinnedSha \in BOOLEAN
  /\ bloblessClone \in BOOLEAN
  /\ lockfileKeyed \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ hasSecret = FALSE
  /\ pinnedSha = TRUE
  /\ bloblessClone = TRUE
  /\ lockfileKeyed = TRUE
  /\ admitted = TRUE

AdmitSafeCache ==
  /\ hasSecret' = FALSE
  /\ pinnedSha' = TRUE
  /\ bloblessClone' = TRUE
  /\ lockfileKeyed' = TRUE
  /\ admitted' = TRUE

RejectSecretCache ==
  /\ hasSecret' = TRUE
  /\ pinnedSha' = TRUE
  /\ bloblessClone' = TRUE
  /\ lockfileKeyed' = TRUE
  /\ admitted' = FALSE

RejectUnpinnedOrShallow ==
  /\ hasSecret' = FALSE
  /\ pinnedSha' \in BOOLEAN
  /\ bloblessClone' \in BOOLEAN
  /\ lockfileKeyed' \in BOOLEAN
  /\ (~pinnedSha' \/ ~bloblessClone' \/ ~lockfileKeyed')
  /\ admitted' = FALSE

Next ==
  \/ AdmitSafeCache
  \/ RejectSecretCache
  \/ RejectUnpinnedOrShallow

Spec == Init /\ [][Next]_vars

AdmittedCacheIsSafe ==
  admitted => (~hasSecret /\ pinnedSha /\ bloblessClone /\ lockfileKeyed)

====
