---- MODULE CiNoise ----
EXTENDS Naturals

CONSTANTS WorkLimit, WarnLevel, Ephemeral, StackPorts, Before, ScopeRows

VARIABLES
  setup, known, unknown, budget, warned,
  reserved, outgoing, second, stack,
  moved, change, proof
budgetVars == <<setup, known, unknown, budget, warned>>
portVars == <<reserved, outgoing, second, stack>>
proofVars == <<moved, change, proof>>
vars == <<budgetVars, portVars, proofVars>>

NoPort == 0
Since(base) == IF base = "event" THEN change ELSE moved \cup change

Init ==
  /\ setup \in 0..3 /\ known \in 0..2 /\ unknown \in 0..2
  /\ budget = "pending" /\ warned = FALSE
  /\ reserved = Before /\ outgoing = NoPort
  /\ second \in BOOLEAN /\ stack = "waiting"
  /\ moved \in SUBSET {"main"} /\ change \in (SUBSET {"row", "hole"}) \ {{}}
  /\ proof = "pending"

Judge ==
  /\ budget = "pending"
  /\ budget' = IF known + unknown > WorkLimit THEN "fail" ELSE "pass"
  /\ warned' = (setup > WarnLevel)
  /\ UNCHANGED <<setup, known, unknown, portVars, proofVars>>

Reserve ==
  /\ stack = "waiting"
  /\ reserved' = reserved \cup StackPorts
  /\ stack' = "reserved"
  /\ UNCHANGED <<budgetVars, outgoing, second, proofVars>>

Connect ==
  /\ stack = "reserved" /\ outgoing = NoPort
  /\ outgoing' \in Ephemeral \ reserved
  /\ UNCHANGED <<budgetVars, reserved, second, stack, proofVars>>

Start ==
  /\ stack = "reserved"
  /\ stack' = IF second \/ outgoing \in StackPorts THEN "refused" ELSE "up"
  /\ UNCHANGED <<budgetVars, reserved, outgoing, second, proofVars>>

Prove ==
  /\ proof = "pending"
  /\ proof' = IF Since("event") \subseteq ScopeRows THEN "pass" ELSE "fail"
  /\ UNCHANGED <<budgetVars, portVars, moved, change>>

Next == Judge \/ Reserve \/ Connect \/ Start \/ Prove \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ setup \in 0..3 /\ known \in 0..2 /\ unknown \in 0..2
  /\ budget \in {"pending", "pass", "fail"} /\ warned \in BOOLEAN
  /\ reserved \subseteq Ephemeral /\ outgoing \in Ephemeral \cup {NoPort}
  /\ second \in BOOLEAN /\ stack \in {"waiting", "reserved", "refused", "up"}
  /\ moved \subseteq {"main"} /\ change \subseteq {"row", "hole"}
  /\ proof \in {"pending", "pass", "fail"}
SetupNeverFails == budget = "fail" => known + unknown > WorkLimit
SlowWorkFails == budget = "pass" => known + unknown <= WorkLimit
SlowSetupWarns == budget # "pending" => warned = (setup > WarnLevel)
KeptReservations == Before \subseteq reserved
StackPortsFree == stack = "refused" => second
SecondStackRefused == stack = "up" => ~second
MainMoveIgnored == proof = "fail" => "hole" \in change
ScopeHoleFails == proof = "pass" => "hole" \notin change
====
