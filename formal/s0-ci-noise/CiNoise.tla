---- MODULE CiNoise ----
EXTENDS Naturals

CONSTANTS WorkLimit, WarnLevel

VARIABLES setup, known, unknown, budget, warned
vars == <<setup, known, unknown, budget, warned>>

Init ==
  /\ setup \in 0..3 /\ known \in 0..2 /\ unknown \in 0..2
  /\ budget = "pending" /\ warned = FALSE

Judge ==
  /\ budget = "pending"
  /\ budget' = IF known + unknown > WorkLimit THEN "fail" ELSE "pass"
  /\ warned' = (setup > WarnLevel)
  /\ UNCHANGED <<setup, known, unknown>>

Next == Judge \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ setup \in 0..3 /\ known \in 0..2 /\ unknown \in 0..2
  /\ budget \in {"pending", "pass", "fail"} /\ warned \in BOOLEAN
SetupNeverFails == budget = "fail" => known + unknown > WorkLimit
SlowWorkFails == budget = "pass" => known + unknown <= WorkLimit
SlowSetupWarns == budget # "pending" => warned = (setup > WarnLevel)
====
