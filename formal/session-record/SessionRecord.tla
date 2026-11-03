------------------------- MODULE SessionRecord -------------------------
CONSTANTS ActualDate, WrongDate
VARIABLES merged, recorded, checked, accepted
vars == <<merged, recorded, checked, accepted>>
Consistent == IF merged THEN recorded = ActualDate ELSE recorded = "none"
Init == /\ merged \in BOOLEAN
        /\ recorded \in {"none", ActualDate, WrongDate}
        /\ checked = FALSE
        /\ accepted = FALSE
Validate == /\ ~checked
            /\ accepted' = Consistent
            /\ checked' = TRUE
            /\ UNCHANGED <<merged, recorded>>
Next == Validate \/ (checked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ merged \in BOOLEAN
          /\ recorded \in {"none", ActualDate, WrongDate}
          /\ checked \in BOOLEAN
          /\ accepted \in BOOLEAN
ExactConsistency == checked => (accepted = Consistent)
=============================================================================
