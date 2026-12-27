---- MODULE BuildCache ----
EXTENDS Naturals

VARIABLES cachesNext, keyV2, restoreKeysValid, keepsTurbo, keepsStorybook, admitted

vars == <<cachesNext, keyV2, restoreKeysValid, keepsTurbo, keepsStorybook, admitted>>

TypeOK ==
  /\ cachesNext \in BOOLEAN
  /\ keyV2 \in BOOLEAN
  /\ restoreKeysValid \in BOOLEAN
  /\ keepsTurbo \in BOOLEAN
  /\ keepsStorybook \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ cachesNext = FALSE
  /\ keyV2 = TRUE
  /\ restoreKeysValid = TRUE
  /\ keepsTurbo = TRUE
  /\ keepsStorybook = TRUE
  /\ admitted = TRUE

AdmitSafeBuildCache ==
  /\ cachesNext' = FALSE
  /\ keyV2' = TRUE
  /\ restoreKeysValid' = TRUE
  /\ keepsTurbo' = TRUE
  /\ keepsStorybook' = TRUE
  /\ admitted' = TRUE

RejectNextCache ==
  /\ cachesNext' = TRUE
  /\ keyV2' \in BOOLEAN
  /\ restoreKeysValid' \in BOOLEAN
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ admitted' = FALSE

RejectOldKey ==
  /\ cachesNext' = FALSE
  /\ keyV2' = FALSE
  /\ restoreKeysValid' \in BOOLEAN
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ admitted' = FALSE

RejectBadRestoreKeys ==
  /\ cachesNext' = FALSE
  /\ keyV2' = TRUE
  /\ restoreKeysValid' = FALSE
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ admitted' = FALSE

RejectDroppedCache ==
  /\ cachesNext' = FALSE
  /\ keyV2' = TRUE
  /\ restoreKeysValid' = TRUE
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ (~keepsTurbo' \/ ~keepsStorybook')
  /\ admitted' = FALSE

Next ==
  \/ AdmitSafeBuildCache
  \/ RejectNextCache
  \/ RejectOldKey
  \/ RejectBadRestoreKeys
  \/ RejectDroppedCache

Spec == Init /\ [][Next]_vars

AdmittedBuildCacheIsSafe ==
  admitted => (~cachesNext /\ keyV2 /\ restoreKeysValid /\ keepsTurbo /\ keepsStorybook)

NextCacheNeverAdmitted ==
  cachesNext => ~admitted

OldKeyNeverAdmitted ==
  ~keyV2 => ~admitted

RestoreKeysNeverAdmitted ==
  ~restoreKeysValid => ~admitted

====
