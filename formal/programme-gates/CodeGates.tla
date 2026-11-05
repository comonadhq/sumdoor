-------------------------- MODULE CodeGates --------------------------
VARIABLES reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered
vars == <<reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Runtimes == {"bun", "next", "bundled"}
Nodes == {"entry", "middle", "fixture", "unused"}
RuntimeEdges(node) == IF node = "entry" THEN {"middle"}
                      ELSE IF node = "middle" THEN {"fixture"}
                      ELSE IF node = "fixture" THEN {"entry"} ELSE {}
Init == /\ reserved = {"test"}
        /\ allocated = FALSE
        /\ automaticPort = "unallocated"
        /\ rootRuntime \in Runtimes
        /\ frontier = {<<rootRuntime, "entry">>}
        /\ visited = {}
        /\ selected = {}
        /\ closureChecked = FALSE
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
            /\ UNCHANGED <<reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, sqlKind, schemaChecked, discovered>>
Discover == /\ ~schemaChecked
            /\ discovered' = IF sqlKind = "join" THEN "none" ELSE "catalogue"
            /\ schemaChecked' = TRUE
            /\ UNCHANGED <<reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind>>
Walk == /\ ~closureChecked
        /\ frontier # {}
        /\ \E edge \in frontier:
             /\ frontier' = (frontier \ {edge}) \cup
                              ({<<edge[1], target>> : target \in RuntimeEdges(edge[2])} \ (visited \cup {edge}))
             /\ visited' = visited \cup {edge}
             /\ selected' = selected \cup {edge[2]}
        /\ UNCHANGED <<reserved, allocated, automaticPort, rootRuntime, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Finish == /\ ~closureChecked /\ frontier = {}
          /\ closureChecked' = TRUE
          /\ UNCHANGED <<reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Allocate == /\ ~allocated
            /\ automaticPort' \in ({"test", "free"} \ reserved)
            /\ allocated' = TRUE
            /\ UNCHANGED <<reserved, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Next == Allocate \/ Discover \/ Evaluate \/ Walk \/ Finish \/ (checked /\ closureChecked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ reserved = {"test"}
          /\ allocated \in BOOLEAN
          /\ automaticPort \in {"unallocated", "test", "free"}
          /\ rootRuntime \in Runtimes
          /\ frontier \subseteq (Runtimes \X Nodes)
          /\ visited \subseteq (Runtimes \X Nodes)
          /\ selected \subseteq Nodes
          /\ closureChecked \in BOOLEAN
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
ClosureExact == closureChecked => selected = {"entry", "middle", "fixture"}
OriginRetained == \A edge \in (frontier \cup visited): edge[1] = rootRuntime
UnrelatedExcluded == "unused" \notin selected
FixturePortsOwned == allocated => automaticPort \notin reserved
NoProviderRead == studioSetting = "empty"
=============================================================================
