------------------------------ MODULE B04Chain ------------------------------
EXTENDS Naturals, Sequences
Order == <<"S5", "S5b", "S1", "S2", "S2b", "S4", "S3", "S4b", "S6">>
Accounts == {"T6", "T7"}
Gates == Accounts \cup {"T5", "B03S3"}
Edge(s) == CASE s \in {"S5", "S5b"} -> {}
             [] s = "S2b" -> Accounts \cup {"T5"}
             [] s \in {"S4b", "S6"} -> Accounts \cup {"B03S3"}
             [] OTHER -> Accounts
Sessions == {Order[i] : i \in 1..Len(Order)}
Pos(s) == CHOOSE i \in 1..Len(Order) : Order[i] = s
VARIABLES done
vars == <<done>>
Init == done = {}
Resolve(g) == /\ g \in Gates \ done
              /\ done' = done \cup {g}
Merge(i) == /\ Order[i] \notin done
            /\ i > 1 => Order[i - 1] \in done
            /\ Edge(Order[i]) \subseteq done
            /\ done' = done \cup {Order[i]}
Next == \/ \E g \in Gates : Resolve(g)
        \/ \E i \in 1..Len(Order) : Merge(i)
        \/ (Sessions \cup Gates \subseteq done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == done \subseteq Sessions \cup Gates
RunOrder == \A i \in 2..Len(Order) : Order[i] \in done => Order[i - 1] \in done
EdgesHeld == \A s \in Sessions : s \in done => Edge(s) \subseteq done
FirstDeploymentReady ==
  ({"S2b"} \cup Accounts \subseteq done /\ "S4" \notin done) => ENABLED Merge(Pos("S4"))
=============================================================================
