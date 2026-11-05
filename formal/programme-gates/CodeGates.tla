-------------------------- MODULE CodeGates --------------------------
VARIABLES reserved, allocated, automaticPort, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered
vars == <<reserved, allocated, automaticPort, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Init == /\ reserved = {"test"}
        /\ allocated = FALSE
        /\ automaticPort = "unallocated"
        /\ mode \in {"strict", "pending", "advisory"}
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
            /\ UNCHANGED <<reserved, allocated, automaticPort, mode, violations, studioSetting, sqlKind, schemaChecked, discovered>>
Discover == /\ ~schemaChecked
            /\ discovered' = IF sqlKind = "join" THEN "none" ELSE "catalogue"
            /\ schemaChecked' = TRUE
            /\ UNCHANGED <<reserved, allocated, automaticPort, mode, violations, studioSetting, checked, exitCode, reported, sqlKind>>
Allocate == /\ ~allocated
            /\ automaticPort' \in ({"test", "free"} \ reserved)
            /\ allocated' = TRUE
            /\ UNCHANGED <<reserved, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Next == Allocate \/ Discover \/ Evaluate \/ (checked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ reserved = {"test"}
          /\ allocated \in BOOLEAN
          /\ automaticPort \in {"unallocated", "test", "free"}
          /\ mode \in {"strict", "pending", "advisory"}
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
FixturePortsOwned == allocated => automaticPort \notin reserved
NoProviderRead == studioSetting = "empty"
=============================================================================
