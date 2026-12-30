---- MODULE CiNoise ----
EXTENDS Naturals

CONSTANTS
  SetupLevel, StepLevel, StepLimit, JobLevel, WallLevel,
  Ephemeral, StackPorts, Before, ScopeRows

VARIABLES
  setup, plan, step, other, budget, warned,
  reserved, outgoing, second, stack,
  moved, change, proof
budgetVars == <<setup, plan, step, other, budget, warned>>
portVars == <<reserved, outgoing, second, stack>>
proofVars == <<moved, change, proof>>
vars == <<budgetVars, portVars, proofVars>>

Over(row) ==
  CASE row = "setup" -> setup > SetupLevel
    [] row = "step" -> step > StepLevel /\ step <= StepLimit
    [] row = "job" -> step + other > JobLevel
    [] row = "wall" -> plan + step + other > WallLevel
NoPort == 0
Since(base) == IF base = "event" THEN change ELSE moved \cup change

Init ==
  /\ setup \in 0..2 /\ plan \in 0..2 /\ step \in 0..3 /\ other \in 0..3
  /\ budget = "pending" /\ warned = {}
  /\ reserved = Before /\ outgoing = NoPort
  /\ second \in BOOLEAN /\ stack = "waiting"
  /\ moved \in SUBSET {"main"} /\ change \in (SUBSET {"row", "hole"}) \ {{}}
  /\ proof = "pending"

Judge ==
  /\ budget = "pending"
  /\ budget' = IF step > StepLimit THEN "fail" ELSE "pass"
  /\ warned' = {row \in {"setup", "step", "job", "wall"} : Over(row)}
  /\ UNCHANGED <<setup, plan, step, other, portVars, proofVars>>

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
  /\ setup \in 0..2 /\ plan \in 0..2 /\ step \in 0..3 /\ other \in 0..3
  /\ budget \in {"pending", "pass", "fail"}
  /\ warned \subseteq {"setup", "step", "job", "wall"}
  /\ reserved \subseteq Ephemeral /\ outgoing \in Ephemeral \cup {NoPort}
  /\ second \in BOOLEAN /\ stack \in {"waiting", "reserved", "refused", "up"}
  /\ moved \subseteq {"main"} /\ change \subseteq {"row", "hole"}
  /\ proof \in {"pending", "pass", "fail"}
OnlyStepsFail == budget = "fail" => step > StepLimit
SlowStepFails == budget = "pass" => step <= StepLimit
SlowRunWarns ==
  budget # "pending" =>
    (budget = "pass" /\ warned = {}) =
      ( /\ setup <= SetupLevel /\ step <= StepLevel
        /\ step + other <= JobLevel /\ plan + step + other <= WallLevel )
KeptReservations == Before \subseteq reserved
StackPortsFree == stack = "refused" => second
SecondStackRefused == stack = "up" => ~second
MainMoveIgnored == proof = "fail" => "hole" \in change
ScopeHoleFails == proof = "pass" => "hole" \notin change
====
