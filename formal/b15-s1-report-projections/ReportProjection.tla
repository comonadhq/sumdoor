---- MODULE ReportProjection ----
EXTENDS Integers

VARIABLES own, visible, eligible, card, cash, evidence, rate,
          income, cost, refund, net, step, spent, returned, draw, kept, published
facts == <<own, visible, eligible, card, cash, evidence, rate, income, cost, refund, net>>
vars == <<facts, step, spent, returned, draw, kept, published>>
Positive(n) == IF n > 0 THEN n ELSE 0
Allowed == own /\ visible /\ eligible /\ rate /\ (~card \/ ~cash \/ evidence)
Received == IF own THEN income ELSE 0
Allocation == IF own THEN Positive(net) ELSE 0
Withdrawal == IF own THEN Positive(-net) ELSE 0
Sources == Received + returned + draw
Sinks == spent + Allocation + kept
Bound == 4

Init ==
  /\ own \in BOOLEAN /\ visible \in BOOLEAN /\ eligible \in BOOLEAN
  /\ card \in BOOLEAN /\ cash \in BOOLEAN /\ evidence \in BOOLEAN /\ rate \in BOOLEAN
  /\ income \in {0,2,4} /\ cost \in {1,3} /\ refund \in {0,1,2} /\ net \in -1..1
  /\ step = "read" /\ spent = 0 /\ returned = 0 /\ draw = 0 /\ kept = 0
  /\ published = FALSE

SelectRows ==
  /\ step = "read" /\ step' = "selected"
  /\ spent' = IF Allowed THEN Positive(cost - refund) ELSE 0
  /\ returned' = IF Allowed THEN Positive(refund - cost) ELSE 0
  /\ UNCHANGED <<facts, draw, kept, published>>

Balance ==
  /\ step = "selected" /\ step' = "balanced"
  /\ LET residual == Received + returned + Withdrawal - spent - Allocation
     IN /\ draw' = Withdrawal + Positive(-residual)
        /\ kept' = Positive(residual)
  /\ UNCHANGED <<facts, spent, returned, published>>

Publish ==
  /\ step = "balanced" /\ step' = "done"
  /\ published' = (own /\ Sources <= Bound /\ Sinks <= Bound)
  /\ UNCHANGED <<facts, spent, returned, draw, kept>>

Next == SelectRows \/ Balance \/ Publish \/ (step = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ step \in {"read","selected","balanced","done"}
  /\ spent \in Nat /\ returned \in Nat /\ draw \in Nat /\ kept \in Nat
  /\ published \in BOOLEAN
OwnSpace == ~own => (~published /\ Sources = 0 /\ Sinks = 0)
EligibleOnly == ~Allowed => spent = 0 /\ returned = 0
Conservation == step \in {"balanced","done"} => Sources = Sinks
OneResidual == kept > 0 => draw = Withdrawal
Exact == step = "done" => (published = (own /\ Sources <= Bound))
====
