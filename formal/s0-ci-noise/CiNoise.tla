---- MODULE CiNoise ----
EXTENDS Naturals

CONSTANTS WorkLimit, WarnLevel, Ephemeral, StackPorts, Before

VARIABLES setup, known, unknown, budget, warned, reserved, outgoing, second, stack
budgetVars == <<setup, known, unknown, budget, warned>>
portVars == <<reserved, outgoing, second, stack>>
vars == <<budgetVars, portVars>>

NoPort == 0

Init ==
  /\ setup \in 0..3 /\ known \in 0..2 /\ unknown \in 0..2
  /\ budget = "pending" /\ warned = FALSE
  /\ reserved = Before /\ outgoing = NoPort
  /\ second \in BOOLEAN /\ stack = "waiting"

Judge ==
  /\ budget = "pending"
  /\ budget' = IF known + unknown > WorkLimit THEN "fail" ELSE "pass"
  /\ warned' = (setup > WarnLevel)
  /\ UNCHANGED <<setup, known, unknown, portVars>>

Reserve ==
  /\ stack = "waiting"
  /\ reserved' = reserved \cup StackPorts
  /\ stack' = "reserved"
  /\ UNCHANGED <<budgetVars, outgoing, second>>

Connect ==
  /\ stack = "reserved" /\ outgoing = NoPort
  /\ outgoing' \in Ephemeral \ reserved
  /\ UNCHANGED <<budgetVars, reserved, second, stack>>

Start ==
  /\ stack = "reserved"
  /\ stack' = IF second \/ outgoing \in StackPorts THEN "refused" ELSE "up"
  /\ UNCHANGED <<budgetVars, reserved, outgoing, second>>

Next == Judge \/ Reserve \/ Connect \/ Start \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ setup \in 0..3 /\ known \in 0..2 /\ unknown \in 0..2
  /\ budget \in {"pending", "pass", "fail"} /\ warned \in BOOLEAN
  /\ reserved \subseteq Ephemeral /\ outgoing \in Ephemeral \cup {NoPort}
  /\ second \in BOOLEAN /\ stack \in {"waiting", "reserved", "refused", "up"}
SetupNeverFails == budget = "fail" => known + unknown > WorkLimit
SlowWorkFails == budget = "pass" => known + unknown <= WorkLimit
SlowSetupWarns == budget # "pending" => warned = (setup > WarnLevel)
KeptReservations == Before \subseteq reserved
StackPortsFree == stack = "refused" => second
SecondStackRefused == stack = "up" => ~second
====
