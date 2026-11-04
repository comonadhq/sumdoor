-------------------------- MODULE CodeGates --------------------------
VARIABLES mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered
vars == <<mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Init == /\ mode \in {"strict", "pending", "advisory"}
        /\ violations \in BOOLEAN
        /\ studioSetting = "empty"
        /\ checked = FALSE
        /\ exitCode = 0
        /\ reported = "unexamined"
        /\ sqlKind \in {"join", "ddl"}
        /\ schemaChecked = FALSE
        /\ discovered = "unexamined"
Evaluate == /\ ~checked
            /\ exitCode' = IF mode = "strict" /\ violations THEN 1 ELSE 0
            /\ reported' = IF mode = "strict" THEN IF violations THEN "fail" ELSE "pass" ELSE mode
            /\ checked' = TRUE
            /\ UNCHANGED <<mode, violations, studioSetting, sqlKind, schemaChecked, discovered>>
Discover == /\ ~schemaChecked
            /\ discovered' = IF sqlKind = "join" THEN "none" ELSE "catalogue"
            /\ schemaChecked' = TRUE
            /\ UNCHANGED <<mode, violations, studioSetting, checked, exitCode, reported, sqlKind>>
Next == Discover \/ Evaluate \/ (checked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ mode \in {"strict", "pending", "advisory"}
          /\ violations \in BOOLEAN
          /\ studioSetting = "empty"
          /\ checked \in BOOLEAN
          /\ exitCode \in {0, 1}
          /\ reported \in {"unexamined", "fail", "pass", "pending", "advisory"}
          /\ sqlKind \in {"join", "ddl"}
          /\ schemaChecked \in BOOLEAN
          /\ discovered \in {"unexamined", "none", "catalogue"}
StrictFailure == checked => ((exitCode = 1) = (mode = "strict" /\ violations))
FutureIsVisible == checked /\ mode # "strict" => reported = mode
JoinAliasExcluded == schemaChecked /\ sqlKind = "join" => discovered = "none"
DDLRetained == schemaChecked /\ sqlKind = "ddl" => discovered = "catalogue"
NoProviderRead == studioSetting = "empty"
=============================================================================
