------------------------------ MODULE B03 ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
VARIABLES outcomes, clauses, dependencies, routeInput, results, checked,
          inverse, remaining, phase, success, domain, imported, route
vars == <<outcomes, clauses, dependencies, routeInput, results, checked,
          inverse, remaining, phase, success, domain, imported, route>>
Legs == 1..3
Edges == {"B01", "B02"} \X {"B03/S1", "B03/S2"}
NamedDomain == {"pending", "posted", "excluded", "needs_review"}
Init == /\ outcomes \in [Legs -> {"pass", "exit", "signal"}]
        /\ clauses \in [1..2 -> BOOLEAN]
        /\ dependencies \in SUBSET Edges
        /\ routeInput \in {"ci", "lane", "missing", "mismatch"}
        /\ results = <<>> /\ checked = <<>> /\ inverse = {}
        /\ remaining = dependencies /\ phase = "legs" /\ success = FALSE
        /\ domain = NamedDomain /\ imported = "main249" /\ route = "unset"
RunLeg == /\ phase = "legs" /\ Len(results) < 3
          /\ LET i == Len(results) + 1 IN
             results' = Append(results,
               IF \E j \in 1..Len(results): results[j] = "signal"
               THEN "skip" ELSE outcomes[i])
          /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, checked,
                         inverse, remaining, phase, success, domain, imported, route>>
Finish == /\ phase = "legs" /\ Len(results) = 3
          /\ success' = (\A i \in Legs: results[i] = "pass")
          /\ phase' = "clauses"
          /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, results, checked,
                         inverse, remaining, domain, imported, route>>
CheckClause == /\ phase = "clauses" /\ Len(checked) < 2
               /\ checked' = Append(checked, clauses[Len(checked) + 1])
               /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, results,
                              inverse, remaining, phase, success, domain, imported, route>>
StartInverse == /\ phase = "clauses" /\ Len(checked) = 2 /\ phase' = "inverse"
                /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, results,
                               checked, inverse, remaining, success, domain, imported, route>>
InvertEdge == /\ phase = "inverse" /\ remaining # {}
              /\ \E e \in remaining:
                   /\ inverse' = inverse \cup {<<e[2], e[1]>>}
                   /\ remaining' = remaining \ {e}
              /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, results,
                             checked, phase, success, domain, imported, route>>
PreserveDocs == /\ phase = "inverse" /\ remaining = {} /\ phase' = "routing"
                /\ domain' = domain /\ imported' = imported
                /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, results,
                               checked, inverse, remaining, success, route>>
RoutePgTAP == /\ phase = "routing" /\ phase' = "done"
              /\ route' = CASE routeInput = "ci" -> "default54822"
                            [] routeInput = "lane" -> "selectedLane"
                            [] OTHER -> "refuse"
              /\ UNCHANGED <<outcomes, clauses, dependencies, routeInput, results,
                             checked, inverse, remaining, success, domain, imported>>
Idle == UNCHANGED vars
Next == RunLeg \/ Finish \/ CheckClause \/ StartInverse \/ InvertEdge
        \/ PreserveDocs \/ RoutePgTAP \/ Idle
Spec == Init /\ [][Next]_vars
TypeOK == /\ Len(results) <= 3 /\ Len(checked) <= 2
          /\ phase \in {"legs", "clauses", "inverse", "routing", "done"}
          /\ success \in BOOLEAN /\ remaining \subseteq dependencies
OrderedLegs == \A i \in 1..Len(results):
  results[i] = IF \E j \in 1..(i-1): outcomes[j] = "signal"
               THEN "skip" ELSE outcomes[i]
FailureIsRed == phase # "legs" =>
  (success = (\A i \in Legs: outcomes[i] = "pass"))
SignalStops == \A i \in 1..Len(results): results[i] = "signal" =>
  (\A j \in (i+1)..Len(results): results[j] = "skip")
ClauseIsolation == \A i \in 1..Len(checked): checked[i] = clauses[i]
CanonicalInverse == inverse = {<<e[2], e[1]>>: e \in (dependencies \ remaining)}
DomainPreserved == domain = NamedDomain /\ imported = "main249"
SafeRouting == phase = "done" =>
  /\ (routeInput = "ci" => route = "default54822")
  /\ (routeInput = "lane" => route = "selectedLane")
  /\ (routeInput \in {"missing", "mismatch"} => route = "refuse")
=============================================================================
