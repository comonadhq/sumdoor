---- MODULE BuildCache ----
EXTENDS Naturals

VARIABLES cachesNext, keyV2, keepsTurbo, keepsStorybook, admitted

vars == <<cachesNext, keyV2, keepsTurbo, keepsStorybook, admitted>>

TypeOK ==
  /\ cachesNext \in BOOLEAN
  /\ keyV2 \in BOOLEAN
  /\ keepsTurbo \in BOOLEAN
  /\ keepsStorybook \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ cachesNext = FALSE
  /\ keyV2 = TRUE
  /\ keepsTurbo = TRUE
  /\ keepsStorybook = TRUE
  /\ admitted = TRUE

AdmitSafeBuildCache ==
  /\ cachesNext' = FALSE
  /\ keyV2' = TRUE
  /\ keepsTurbo' = TRUE
  /\ keepsStorybook' = TRUE
  /\ admitted' = TRUE

RejectNextCache ==
  /\ cachesNext' = TRUE
  /\ keyV2' \in BOOLEAN
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ admitted' = FALSE

RejectOldKey ==
  /\ cachesNext' = FALSE
  /\ keyV2' = FALSE
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ admitted' = FALSE

RejectDroppedCache ==
  /\ cachesNext' = FALSE
  /\ keyV2' = TRUE
  /\ keepsTurbo' \in BOOLEAN
  /\ keepsStorybook' \in BOOLEAN
  /\ (~keepsTurbo' \/ ~keepsStorybook')
  /\ admitted' = FALSE

Next ==
  \/ AdmitSafeBuildCache
  \/ RejectNextCache
  \/ RejectOldKey
  \/ RejectDroppedCache

Spec == Init /\ [][Next]_vars

AdmittedBuildCacheIsSafe ==
  admitted => (~cachesNext /\ keyV2 /\ keepsTurbo /\ keepsStorybook)

NextCacheNeverAdmitted ==
  cachesNext => ~admitted

OldKeyNeverAdmitted ==
  ~keyV2 => ~admitted

====
