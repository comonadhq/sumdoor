---- MODULE Reports ----
EXTENDS Integers, Sequences

VARIABLES user, scope, disabled, peer, basis, gap, fit, stage, decision,
          owner, leaves, depth, reply
request == <<user, scope, disabled, peer, basis, gap, fit>>
projection == <<owner, leaves, depth>>
vars == <<request, stage, decision, projection, reply>>
Users == {"owner", "other"}
Reasons == {"complete", "missing_rate"}
Basis == {"cash", "accrual"}
Blocked == disabled \/ peer = "disabled"
Missing == ~scope \/ peer = "missing"
Allowed == ~Blocked /\ ~Missing
Amount == IF basis = "cash" THEN 2 ELSE 4
Total == Amount + 3
Sum == leaves[1] + leaves[2] + leaves[3]

Init ==
  /\ user \in Users /\ scope \in BOOLEAN /\ disabled \in BOOLEAN
  /\ peer \in {"none", "visible", "disabled", "missing"}
  /\ basis \in Basis /\ gap \in Reasons /\ fit \in 0..4
  /\ stage = "new" /\ decision = "pending"
  /\ owner = "none" /\ leaves = <<0,0,0>> /\ depth = 0 /\ reply = <<>>

Dispatch ==
  /\ stage = "new"
  /\ decision' = IF Blocked THEN "forbidden" ELSE IF Missing THEN "scope" ELSE "read"
  /\ stage' = IF decision' = "read" THEN "accepted" ELSE "done"
  /\ UNCHANGED <<request, projection, reply>>

Read ==
  /\ stage = "accepted"
  /\ owner' = user /\ leaves' = <<Amount,2,1>> /\ stage' = "sized"
  /\ UNCHANGED <<request, decision, depth, reply>>

Fold ==
  /\ stage = "sized" /\ depth < fit /\ depth < 3
  /\ depth' = depth + 1
  /\ leaves' = CASE depth = 0 -> <<leaves[1],leaves[2]+leaves[3],0>>
                 [] depth = 1 -> <<leaves[1]+leaves[2],0,0>>
                 [] OTHER -> <<Sum,0,0>>
  /\ UNCHANGED <<request, stage, decision, owner, reply>>

Answer ==
  /\ stage = "sized" /\ (depth = fit \/ depth = 3)
  /\ reply' = IF depth < fit THEN <<>> ELSE <<gap,owner,basis,Sum>>
  /\ stage' = "done"
  /\ UNCHANGED <<request, decision, projection>>

Next == Dispatch \/ Read \/ Fold \/ Answer \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ owner \in Users \cup {"none"} /\ depth \in 0..3
          /\ stage \in {"new","accepted","sized","done"}
          /\ decision \in {"pending","forbidden","scope","read"}
Visibility == stage # "new" =>
              /\ (decision = "read") = Allowed
              /\ (decision = "forbidden") = Blocked
              /\ (decision = "scope") = (~Blocked /\ Missing)
Isolation == /\ owner # "none" => (Allowed /\ owner = user)
             /\ ~Allowed => reply = <<>>
Coverage == reply # <<>> => (reply[1] = gap /\ reply[2] = user /\ reply[3] = basis)
Conservation == owner # "none" =>
                /\ Sum = Total
                /\ depth < 2 => (leaves[1] = Amount /\ leaves[2] + leaves[3] = 3)
Response == (stage = "done" /\ Allowed) =>
            IF fit > 3 THEN reply = <<>> ELSE (depth = fit /\ reply = <<gap,user,basis,Total>>)
====
