------------------------- MODULE Registry -------------------------
CONSTANTS Doors
VARIABLES exposed, scope, kind, checked, admitted
vars == <<exposed, scope, kind, checked, admitted>>
Scopes == {"none", "known", "unknown"}
Kinds == {"query", "mutation", "subscription"}
Valid(d) == ~exposed[d] \/ (scope[d] = "known" /\ kind[d] # "subscription")
Admissible == \A d \in Doors : Valid(d)
Init == /\ exposed \in [Doors -> BOOLEAN]
        /\ scope \in [Doors -> Scopes]
        /\ kind \in [Doors -> Kinds]
        /\ checked = FALSE
        /\ admitted = FALSE
Build == /\ ~checked
         /\ admitted' = Admissible
         /\ checked' = TRUE
         /\ UNCHANGED <<exposed, scope, kind>>
Next == Build \/ (checked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ exposed \in [Doors -> BOOLEAN]
          /\ scope \in [Doors -> Scopes]
          /\ kind \in [Doors -> Kinds]
          /\ checked \in BOOLEAN
          /\ admitted \in BOOLEAN
ExactAdmission == checked => (admitted = Admissible)
NoUnscopedDoor == (checked /\ admitted) =>
                    \A d \in Doors : exposed[d] => scope[d] = "known"
=============================================================================
