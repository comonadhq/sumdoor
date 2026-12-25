---- MODULE ExcludedStatus ----
EXTENDS Naturals

VARIABLES file, word, verdict

Files == {"none", "statusA", "ledger", "docs"}
Words == {"none", "excluded", "internal"}
Verdicts == {"none", "pass", "fail"}

vars == <<file, word, verdict>>

TypeOK ==
  /\ file \in Files
  /\ word \in Words
  /\ verdict \in Verdicts

Init ==
  /\ file = "none"
  /\ word = "none"
  /\ verdict = "none"

CheckStatusAExcluded ==
  /\ verdict = "none"
  /\ file' = "statusA"
  /\ word' = "excluded"
  /\ verdict' = "pass"

CheckLedgerExcluded ==
  /\ verdict = "none"
  /\ file' = "ledger"
  /\ word' = "excluded"
  /\ verdict' = "fail"

CheckDocsExcluded ==
  /\ verdict = "none"
  /\ file' = "docs"
  /\ word' = "excluded"
  /\ verdict' = "fail"

CheckStatusAInternal ==
  /\ verdict = "none"
  /\ file' = "statusA"
  /\ word' = "internal"
  /\ verdict' = "fail"

Finished ==
  /\ verdict # "none"
  /\ UNCHANGED vars

Next ==
  \/ CheckStatusAExcluded
  \/ CheckLedgerExcluded
  \/ CheckDocsExcluded
  \/ CheckStatusAInternal
  \/ Finished

Spec == Init /\ [][Next]_vars

StatusAExcludedPasses ==
  (file = "statusA" /\ word = "excluded") => verdict = "pass"

OtherCatalogueExcludedFails ==
  (file = "ledger" /\ word = "excluded") => verdict = "fail"

DocsExcludedFails ==
  (file = "docs" /\ word = "excluded") => verdict = "fail"

StatusAInternalFails ==
  (file = "statusA" /\ word = "internal") => verdict = "fail"
====
