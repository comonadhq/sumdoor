---- MODULE Preservation ----
VARIABLES changed, failed, verdict
inputs == <<changed, failed>>
vars == <<inputs, verdict>>

Prior == {"B04", "B13"}
Protected == {"B22", "other"}
Blocks == Prior \cup {"B22b", "B31b"} \cup Protected
Checks == {"DZ-91", "DZ-92", "transactions", "neutral"}

Init ==
  /\ changed \in SUBSET Blocks
  /\ failed \in SUBSET Checks
  /\ verdict = "pending"

Compare ==
  /\ verdict = "pending"
  /\ UNCHANGED inputs
  /\ LET amended == Prior \cup {"B22b", "B31b"}
     IN verdict' = IF changed \ amended = {} /\ failed = {} THEN "pass" ELSE "fail"

Next == Compare \/ (verdict # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == verdict \in {"pending", "pass", "fail"}
DomainPreserved == verdict = "pass" => failed = {}
DependenciesPreserved == verdict = "pass" => changed \cap Protected = {}
AmendmentsAccepted ==
  verdict # "pending" /\ failed = {} /\ changed \cap Protected = {} => verdict = "pass"
====
