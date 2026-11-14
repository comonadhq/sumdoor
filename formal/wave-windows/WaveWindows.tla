------------------------- MODULE WaveWindows -------------------------
EXTENDS Integers
CONSTANTS Lead, Days
VARIABLES stub, days, checked, accepted
vars == <<stub, days, checked, accepted>>
Clear == ~(stub /\ days <= Lead)
Init == /\ stub \in BOOLEAN
        /\ days \in Days
        /\ checked = FALSE
        /\ accepted = FALSE
Validate == /\ ~checked
            /\ accepted' = Clear
            /\ checked' = TRUE
            /\ UNCHANGED <<stub, days>>
Next == Validate \/ (checked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ stub \in BOOLEAN
          /\ days \in Days
          /\ checked \in BOOLEAN
          /\ accepted \in BOOLEAN
ExactWindow == checked => (accepted = Clear)
=============================================================================
