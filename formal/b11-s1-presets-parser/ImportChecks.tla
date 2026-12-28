---- MODULE ImportChecks ----
VARIABLES pure, migrationOnly, covered, duplicate, exact, skip, currency, invalid,
          gate, header, row
inputs == <<pure, migrationOnly, covered, duplicate, exact, skip, currency, invalid>>
vars == <<inputs, gate, header, row>>

Init ==
  /\ pure \in BOOLEAN
  /\ migrationOnly \in BOOLEAN
  /\ covered \in BOOLEAN
  /\ duplicate \in BOOLEAN
  /\ exact \in BOOLEAN
  /\ skip \in BOOLEAN
  /\ currency \in BOOLEAN
  /\ invalid \in BOOLEAN
  /\ gate = "pending"
  /\ header = "pending"
  /\ row = "pending"

Check ==
  /\ gate = "pending"
  /\ UNCHANGED inputs
  /\ gate' = IF pure /\ migrationOnly /\ covered THEN "pass" ELSE "fail"
  /\ header' = IF duplicate THEN "refused" ELSE IF exact THEN "preset" ELSE "manual"
  /\ row' = IF duplicate THEN "none" ELSE IF skip THEN "skipped"
            ELSE IF currency THEN "omitted" ELSE IF invalid THEN "invalid" ELSE "valid"

Next == Check \/ (gate # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ gate \in {"pass", "fail", "pending"}
  /\ header \in {"pending", "refused", "preset", "manual"}
  /\ row \in {"pending", "none", "skipped", "omitted", "invalid", "valid"}

GateCoverage == gate # "pending" => (gate = "pass") = (pure /\ migrationOnly /\ covered)
UniqueMatch ==
  header # "pending" =>
    /\ (header = "refused") = duplicate
    /\ (header = "preset") = (exact /\ ~duplicate)
RowPriority ==
  row # "pending" =>
    /\ (row = "none") = duplicate
    /\ (row = "skipped") = (~duplicate /\ skip)
    /\ (row = "omitted") = (~duplicate /\ ~skip /\ currency)
    /\ (row = "invalid") = (~duplicate /\ ~skip /\ ~currency /\ invalid)
    /\ (row = "valid") = (~duplicate /\ ~skip /\ ~currency /\ ~invalid)
====
