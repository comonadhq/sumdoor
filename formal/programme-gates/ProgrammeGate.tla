------------------------- MODULE ProgrammeGate -------------------------
VARIABLES setting, rendered, providerLookup
vars == <<setting, rendered, providerLookup>>
Init == /\ setting = "empty"
        /\ rendered = FALSE
        /\ providerLookup = FALSE
Render == /\ ~rendered
          /\ providerLookup' = (setting # "empty")
          /\ rendered' = TRUE
          /\ UNCHANGED setting
Next == Render \/ (rendered /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ setting = "empty"
          /\ rendered \in BOOLEAN
          /\ providerLookup \in BOOLEAN
NoProviderRead == rendered => ~providerLookup
=============================================================================
