---- MODULE CiBudgets ----
EXTENDS Naturals

VARIABLES jobsWithinBudget, stepsWithinLimit, wallWithinBudget, observedNonEmpty, admitted

TypeOK ==
  /\ jobsWithinBudget \in BOOLEAN
  /\ stepsWithinLimit \in BOOLEAN
  /\ wallWithinBudget \in BOOLEAN
  /\ observedNonEmpty \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ jobsWithinBudget = TRUE
  /\ stepsWithinLimit = TRUE
  /\ wallWithinBudget = TRUE
  /\ observedNonEmpty = TRUE
  /\ admitted = TRUE

AdmitWithinBudget ==
  /\ jobsWithinBudget' \in BOOLEAN
  /\ stepsWithinLimit' = TRUE
  /\ wallWithinBudget' \in BOOLEAN
  /\ observedNonEmpty' = TRUE
  /\ admitted' = TRUE

RejectBudgetViolation ==
  /\ jobsWithinBudget' \in BOOLEAN
  /\ stepsWithinLimit' \in BOOLEAN
  /\ wallWithinBudget' \in BOOLEAN
  /\ observedNonEmpty' \in BOOLEAN
  /\ ~(stepsWithinLimit' /\ observedNonEmpty')
  /\ admitted' = FALSE

Next ==
  \/ AdmitWithinBudget
  \/ RejectBudgetViolation

Spec == Init /\ [][Next]_<<jobsWithinBudget, stepsWithinLimit, wallWithinBudget, observedNonEmpty, admitted>>

AdmittedRunWithinStepLimits ==
  admitted => stepsWithinLimit

AdmittedRunNonEmpty ==
  admitted => observedNonEmpty

SlowJobOrWallAdmitted ==
  (stepsWithinLimit /\ observedNonEmpty) => admitted
====
