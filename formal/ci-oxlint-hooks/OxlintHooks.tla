---- MODULE OxlintHooks ----
EXTENDS Naturals

VARIABLES bunFmtImports, oxlintSinglePass, jobsNestedRule, lefthookReactDoctor, noBiomeLeft, admitted

TypeOK ==
  /\ bunFmtImports \in BOOLEAN
  /\ oxlintSinglePass \in BOOLEAN
  /\ jobsNestedRule \in BOOLEAN
  /\ lefthookReactDoctor \in BOOLEAN
  /\ noBiomeLeft \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ bunFmtImports = TRUE
  /\ oxlintSinglePass = TRUE
  /\ jobsNestedRule = TRUE
  /\ lefthookReactDoctor = TRUE
  /\ noBiomeLeft = TRUE
  /\ admitted = TRUE

AdmitOxlintToolchain ==
  /\ bunFmtImports' = TRUE
  /\ oxlintSinglePass' = TRUE
  /\ jobsNestedRule' = TRUE
  /\ lefthookReactDoctor' = TRUE
  /\ noBiomeLeft' = TRUE
  /\ admitted' = TRUE

RejectIncompleteToolchain ==
  /\ bunFmtImports' \in BOOLEAN
  /\ oxlintSinglePass' \in BOOLEAN
  /\ jobsNestedRule' \in BOOLEAN
  /\ lefthookReactDoctor' \in BOOLEAN
  /\ noBiomeLeft' \in BOOLEAN
  /\ ~(bunFmtImports' /\ oxlintSinglePass' /\ jobsNestedRule' /\ lefthookReactDoctor' /\ noBiomeLeft')
  /\ admitted' = FALSE

Next ==
  \/ AdmitOxlintToolchain
  \/ RejectIncompleteToolchain

Spec == Init /\ [][Next]_<<bunFmtImports, oxlintSinglePass, jobsNestedRule, lefthookReactDoctor, noBiomeLeft, admitted>>

AdmittedSingleLinterAndFormatter ==
  admitted => (bunFmtImports /\ oxlintSinglePass /\ noBiomeLeft)

AdmittedNestedAndHooksParity ==
  admitted => (jobsNestedRule /\ lefthookReactDoctor)
====
