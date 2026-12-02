---- MODULE LocalHooks ----
EXTENDS Naturals

VARIABLES prepareSafe, stagedOnly, ciParity, hooksExecutable, admitted

TypeOK ==
  /\ prepareSafe \in BOOLEAN
  /\ stagedOnly \in BOOLEAN
  /\ ciParity \in BOOLEAN
  /\ hooksExecutable \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ prepareSafe = TRUE
  /\ stagedOnly = TRUE
  /\ ciParity = TRUE
  /\ hooksExecutable = TRUE
  /\ admitted = TRUE

AdmitSafeHooks ==
  /\ prepareSafe' = TRUE
  /\ stagedOnly' = TRUE
  /\ ciParity' = TRUE
  /\ hooksExecutable' = TRUE
  /\ admitted' = TRUE

RejectUnsafeHooks ==
  /\ prepareSafe' \in BOOLEAN
  /\ stagedOnly' \in BOOLEAN
  /\ ciParity' \in BOOLEAN
  /\ hooksExecutable' \in BOOLEAN
  /\ ~(prepareSafe' /\ stagedOnly' /\ ciParity' /\ hooksExecutable')
  /\ admitted' = FALSE

Next ==
  \/ AdmitSafeHooks
  \/ RejectUnsafeHooks

Spec == Init /\ [][Next]_<<prepareSafe, stagedOnly, ciParity, hooksExecutable, admitted>>

AdmittedHooksAreSafe ==
  admitted => (prepareSafe /\ stagedOnly /\ hooksExecutable)

AdmittedHooksMatchCi ==
  admitted => ciParity
====
