---- MODULE ExcludedStatus ----
EXTENDS Naturals

VARIABLES file, word, verdict

Files == {"statusA", "statusB", "ledger", "docs"}
Words == {"excluded", "internal"}
Verdicts == {"none", "pass", "fail"}

Exempt == [excluded |-> {"statusA"}, internal |-> {}]

vars == <<file, word, verdict>>

TypeOK ==
  /\ file \in Files \cup {"none"}
  /\ word \in Words \cup {"none"}
  /\ verdict \in Verdicts

Init ==
  /\ file = "none"
  /\ word = "none"
  /\ verdict = "none"

Check ==
  /\ verdict = "none"
  /\ \E f \in Files, w \in Words :
       /\ file' = f
       /\ word' = w
       /\ verdict' = IF f \in Exempt[w] THEN "pass" ELSE "fail"

Finished ==
  /\ verdict # "none"
  /\ UNCHANGED vars

Next ==
  \/ Check
  \/ Finished

Spec == Init /\ [][Next]_vars

StatusAExcludedPasses ==
  (file = "statusA" /\ word = "excluded") => verdict = "pass"

OtherCatalogueExcludedFails ==
  (file \in {"statusB", "ledger"} /\ word = "excluded") => verdict = "fail"

DocsExcludedFails ==
  (file = "docs" /\ word = "excluded") => verdict = "fail"

StatusAInternalFails ==
  (file = "statusA" /\ word = "internal") => verdict = "fail"
====
