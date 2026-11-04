-------------------------- MODULE CodeGates --------------------------
VARIABLES mode, violations, studioSetting, checked, exitCode, reported
vars == <<mode, violations, studioSetting, checked, exitCode, reported>>
Init == /\ mode \in {"strict", "pending", "advisory"}
        /\ violations \in BOOLEAN
        /\ studioSetting = "empty"
        /\ checked = FALSE
        /\ exitCode = 0
        /\ reported = "unexamined"
Evaluate == /\ ~checked
            /\ exitCode' = IF mode = "strict" /\ violations THEN 1 ELSE 0
            /\ reported' = IF mode = "strict" THEN IF violations THEN "fail" ELSE "pass" ELSE mode
            /\ checked' = TRUE
            /\ UNCHANGED <<mode, violations, studioSetting>>
Next == Evaluate \/ (checked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ mode \in {"strict", "pending", "advisory"}
          /\ violations \in BOOLEAN
          /\ studioSetting = "empty"
          /\ checked \in BOOLEAN
          /\ exitCode \in {0, 1}
          /\ reported \in {"unexamined", "fail", "pass", "pending", "advisory"}
StrictFailure == checked => ((exitCode = 1) = (mode = "strict" /\ violations))
FutureIsVisible == checked /\ mode # "strict" => reported = mode
NoProviderRead == studioSetting = "empty"
=============================================================================
