---- MODULE ToolingParity ----
EXTENDS Naturals

VARIABLES singlePass, warningsDenied, nestedRuleActive, allPackagesBiome, admitted

TypeOK ==
  /\ singlePass \in BOOLEAN
  /\ warningsDenied \in BOOLEAN
  /\ nestedRuleActive \in BOOLEAN
  /\ allPackagesBiome \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ singlePass = TRUE
  /\ warningsDenied = TRUE
  /\ nestedRuleActive = TRUE
  /\ allPackagesBiome = TRUE
  /\ admitted = TRUE

AdmitValidConfig ==
  /\ singlePass' = TRUE
  /\ warningsDenied' = TRUE
  /\ nestedRuleActive' = TRUE
  /\ allPackagesBiome' = TRUE
  /\ admitted' = TRUE

RejectRelaxedOrNonBiome ==
  /\ singlePass' \in BOOLEAN
  /\ warningsDenied' \in BOOLEAN
  /\ nestedRuleActive' \in BOOLEAN
  /\ allPackagesBiome' \in BOOLEAN
  /\ ~(singlePass' /\ warningsDenied' /\ nestedRuleActive' /\ allPackagesBiome')
  /\ admitted' = FALSE

Next ==
  \/ AdmitValidConfig
  \/ RejectRelaxedOrNonBiome

Spec == Init /\ [][Next]_<<singlePass, warningsDenied, nestedRuleActive, allPackagesBiome, admitted>>

SinglePassPreservesRules ==
  admitted => (singlePass /\ nestedRuleActive /\ allPackagesBiome)

WarningsDenied ==
  admitted => warningsDenied
====
