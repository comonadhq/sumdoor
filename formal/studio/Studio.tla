----------------------------- MODULE Studio -----------------------------
VARIABLES source, mode, environmentPresent, enabled, admitted
vars == <<source, mode, environmentPresent, enabled, admitted>>
Sources == {"committed", "defaultRender", "laneRender"}
Modes == {"empty", "reference", "absent"}
Resolved == IF mode = "empty" THEN "" ELSE IF environmentPresent THEN "sentinel" ELSE IF mode = "reference" THEN "unresolvedReference" ELSE ""
Init == /\ source \in Sources
        /\ mode \in Modes
        /\ environmentPresent \in BOOLEAN
        /\ enabled \in BOOLEAN
        /\ admitted = FALSE
Admit == /\ ~admitted
         /\ mode = "empty"
         /\ enabled
         /\ admitted' = TRUE
         /\ UNCHANGED <<source, mode, environmentPresent, enabled>>
Next == Admit \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ source \in Sources /\ mode \in Modes
          /\ environmentPresent \in BOOLEAN /\ enabled \in BOOLEAN /\ admitted \in BOOLEAN
ExplicitEmpty == admitted => (mode = "empty" /\ Resolved = "")
StudioAvailable == admitted => enabled
=============================================================================
