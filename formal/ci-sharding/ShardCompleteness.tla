---- MODULE ShardCompleteness ----
EXTENDS Naturals

VARIABLES hasMissing, hasDuplicate, hasExtra, admitted

TypeOK ==
  /\ hasMissing \in BOOLEAN
  /\ hasDuplicate \in BOOLEAN
  /\ hasExtra \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ hasMissing = FALSE
  /\ hasDuplicate = FALSE
  /\ hasExtra = FALSE
  /\ admitted = TRUE

AdmitCompleteShards ==
  /\ hasMissing' = FALSE
  /\ hasDuplicate' = FALSE
  /\ hasExtra' = FALSE
  /\ admitted' = TRUE

RejectMissingFile ==
  /\ hasMissing' = TRUE
  /\ hasDuplicate' = FALSE
  /\ hasExtra' = FALSE
  /\ admitted' = FALSE

RejectDuplicateOrExtra ==
  /\ hasMissing' = FALSE
  /\ hasDuplicate' \in BOOLEAN
  /\ hasExtra' \in BOOLEAN
  /\ (hasDuplicate' \/ hasExtra')
  /\ admitted' = FALSE

Next ==
  \/ AdmitCompleteShards
  \/ RejectMissingFile
  \/ RejectDuplicateOrExtra

Spec == Init /\ [][Next]_<<hasMissing, hasDuplicate, hasExtra, admitted>>

AdmittedShardsAreComplete ==
  admitted => (~hasMissing /\ ~hasDuplicate /\ ~hasExtra)
====
