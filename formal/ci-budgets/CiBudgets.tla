---- MODULE CiBudgets ----
EXTENDS Naturals

VARIABLES jobsWithinBudget, stepsWithinBudget, wallWithinBudget, observedNonEmpty, admitted

TypeOK ==
  /\ jobsWithinBudget \in BOOLEAN
  /\ stepsWithinBudget \in BOOLEAN
  /\ wallWithinBudget \in BOOLEAN
  /\ observedNonEmpty \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ jobsWithinBudget = TRUE
  /\ stepsWithinBudget = TRUE
  /\ wallWithinBudget = TRUE
  /\ observedNonEmpty = TRUE
  /\ admitted = TRUE

AdmitWithinBudget ==
  /\ jobsWithinBudget' = TRUE
  /\ stepsWithinBudget' = TRUE
  /\ wallWithinBudget' = TRUE
  /\ observedNonEmpty' = TRUE
  /\ admitted' = TRUE

RejectBudgetViolation ==
  /\ jobsWithinBudget' \in BOOLEAN
  /\ stepsWithinBudget' \in BOOLEAN
  /\ wallWithinBudget' \in BOOLEAN
  /\ observedNonEmpty' \in BOOLEAN
  /\ ~(jobsWithinBudget' /\ stepsWithinBudget' /\ wallWithinBudget' /\ observedNonEmpty')
  /\ admitted' = FALSE

Next ==
  \/ AdmitWithinBudget
  \/ RejectBudgetViolation

Spec == Init /\ [][Next]_<<jobsWithinBudget, stepsWithinBudget, wallWithinBudget, observedNonEmpty, admitted>>

AdmittedRunWithinBudgets ==
  admitted => (jobsWithinBudget /\ stepsWithinBudget /\ wallWithinBudget)

AdmittedRunNonEmpty ==
  admitted => observedNonEmpty
====
