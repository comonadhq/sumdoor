---- MODULE BunToolchain ----
EXTENDS Naturals

VARIABLES bunFmtSingleFormatter, bunCheckAllPackages, biomeLintStrict, hooksComposed, admitted

TypeOK ==
  /\ bunFmtSingleFormatter \in BOOLEAN
  /\ bunCheckAllPackages \in BOOLEAN
  /\ biomeLintStrict \in BOOLEAN
  /\ hooksComposed \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ bunFmtSingleFormatter = TRUE
  /\ bunCheckAllPackages = TRUE
  /\ biomeLintStrict = TRUE
  /\ hooksComposed = TRUE
  /\ admitted = TRUE

AdmitBunToolchain ==
  /\ bunFmtSingleFormatter' = TRUE
  /\ bunCheckAllPackages' = TRUE
  /\ biomeLintStrict' = TRUE
  /\ hooksComposed' = TRUE
  /\ admitted' = TRUE

RejectSplitOrWeakToolchain ==
  /\ bunFmtSingleFormatter' \in BOOLEAN
  /\ bunCheckAllPackages' \in BOOLEAN
  /\ biomeLintStrict' \in BOOLEAN
  /\ hooksComposed' \in BOOLEAN
  /\ ~(bunFmtSingleFormatter' /\ bunCheckAllPackages' /\ biomeLintStrict' /\ hooksComposed')
  /\ admitted' = FALSE

Next ==
  \/ AdmitBunToolchain
  \/ RejectSplitOrWeakToolchain

Spec == Init /\ [][Next]_<<bunFmtSingleFormatter, bunCheckAllPackages, biomeLintStrict, hooksComposed, admitted>>

AdmittedToolchainSingleFormatter ==
  admitted => bunFmtSingleFormatter

AdmittedToolchainStrictChecks ==
  admitted => (bunCheckAllPackages /\ biomeLintStrict /\ hooksComposed)
====
