---- MODULE MerchantOwnership ----
VARIABLES target, scope, status, requested, arrays, stage, allowed, visible, note
inputs == <<target, scope, status, requested, arrays>>
vars == <<inputs, stage, allowed, visible, note>>
Targets == {"directory", "alias"}
Scopes == {"own", "camelNull", "snakeNull", "sqlNull", "missing"}
Statuses == {"approved", "pending", "rejected", "retired"}

Init ==
  /\ target \in Targets /\ scope \in Scopes
  /\ status \in Statuses /\ requested \in BOOLEAN
  /\ arrays \in BOOLEAN /\ stage = "start"
  /\ allowed = FALSE /\ visible = FALSE /\ note = "absent"

Decide ==
  /\ stage = "start"
  /\ allowed' = (target = "alias" /\ scope = "own")
  /\ stage' = "decided"
  /\ UNCHANGED <<inputs, visible, note>>

Read ==
  /\ stage = "decided"
  /\ visible' = (requested /\ status = "approved")
  /\ stage' = "read"
  /\ UNCHANGED <<inputs, allowed, note>>

Render ==
  /\ stage = "read"
  /\ note' = IF arrays THEN "export" ELSE "absent"
  /\ stage' = "done"
  /\ UNCHANGED <<inputs, allowed, visible>>

Next == Decide \/ Read \/ Render \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ target \in Targets /\ scope \in Scopes /\ status \in Statuses
  /\ requested \in BOOLEAN /\ arrays \in BOOLEAN
  /\ stage \in {"start", "decided", "read", "done"}
  /\ allowed \in BOOLEAN /\ visible \in BOOLEAN /\ note \in {"absent", "export"}
GlobalProtected == allowed => (target # "directory" /\ scope = "own")
SpaceAllowed == (stage # "start" /\ target = "alias" /\ scope = "own") => allowed
ApprovedOnly == visible = (stage \in {"read", "done"} /\ requested /\ status = "approved")
ArrayNote == (note = "export") = (stage = "done" /\ arrays)
====
