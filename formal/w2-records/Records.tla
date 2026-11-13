------------------------------ MODULE Records ------------------------------
Tickets == {"T42", "T43", "T44", "T45", "T46"}
VARIABLES shaped, amends, dzRow, amendedBy, rows, preserved, tickets, edges, stage, admissible
vars == <<shaped, amends, dzRow, amendedBy, rows, preserved, tickets, edges, stage, admissible>>
Facts == <<shaped, amends, dzRow, amendedBy, rows, preserved, tickets, edges>>
Init == /\ shaped \in BOOLEAN /\ amends \in BOOLEAN /\ dzRow \in BOOLEAN /\ amendedBy \in BOOLEAN
        /\ rows \in BOOLEAN /\ preserved \in BOOLEAN
        /\ tickets \in SUBSET Tickets /\ edges \in SUBSET Tickets
        /\ stage = "draft" /\ admissible = FALSE
Classify == /\ stage = "draft"
            /\ admissible' = /\ shaped
                             /\ (amends => (dzRow /\ amendedBy))
                             /\ rows /\ preserved
                             /\ tickets = edges
            /\ stage' = "checked"
            /\ UNCHANGED Facts
Admit == /\ stage = "checked" /\ admissible
         /\ stage' = "admitted"
         /\ UNCHANGED <<shaped, amends, dzRow, amendedBy, rows, preserved, tickets, edges, admissible>>
Next == Classify \/ Admit \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ shaped \in BOOLEAN /\ amends \in BOOLEAN /\ dzRow \in BOOLEAN /\ amendedBy \in BOOLEAN
          /\ rows \in BOOLEAN /\ preserved \in BOOLEAN
          /\ tickets \subseteq Tickets /\ edges \subseteq Tickets
          /\ stage \in {"draft", "checked", "admitted"} /\ admissible \in BOOLEAN
AmendmentRecorded == admissible /\ amends => dzRow /\ amendedBy
ShapeRequired == admissible => shaped
RowsRecorded == admissible => rows
TicketsBound == admissible => edges \subseteq tickets
EdgesDeclared == admissible => tickets \subseteq edges
Preserved == admissible => preserved
AdmittedOnlyAdmissible == stage = "admitted" => admissible
AdmissionExact == stage # "draft" =>
  admissible = (shaped /\ (amends => dzRow /\ amendedBy) /\ rows /\ preserved /\ tickets = edges)
=============================================================================
