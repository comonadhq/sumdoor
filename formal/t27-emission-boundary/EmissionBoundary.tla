---- MODULE EmissionBoundary ----
EXTENDS Integers, FiniteSets

Hub == "emission"
Mapped == {"access", "notifications"}
Sources == Mapped \cup {Hub, "jobs", "unmapped"}
Targets == Sources \cup {"external"}
Modules == {"events", "read-contracts", "internal"}
Contracts == {"events", "read-contracts"}

Edges == [from : Sources, to : Targets, module : Modules]

Admissible(e) ==
  IF e.from = Hub
  THEN e.to \in Mapped /\ e.module = "events"
  ELSE \/ e.from = "jobs"
       \/ e.to \in {"jobs", "external"}
       \/ e.from = e.to
       \/ /\ e.from \in Mapped
          /\ \/ e.to = Hub
             \/ e.to \in Mapped /\ e.module \in Contracts

VARIABLES
  admitted,
  reported,
  judged

vars == <<admitted, reported, judged>>

Init ==
  /\ admitted = {}
  /\ reported = {}
  /\ judged = {}

AdmitImport(e) ==
  /\ Cardinality(judged) < 2
  /\ Admissible(e)
  /\ admitted' = admitted \cup {e}
  /\ judged' = judged \cup {e}
  /\ UNCHANGED reported

ReportBreach(e) ==
  /\ Cardinality(judged) < 2
  /\ ~Admissible(e)
  /\ reported' = reported \cup {e}
  /\ judged' = judged \cup {e}
  /\ UNCHANGED admitted

Finish ==
  /\ Cardinality(judged) = 2
  /\ UNCHANGED vars

Next ==
  \/ \E e \in Edges : AdmitImport(e) \/ ReportBreach(e)
  \/ Finish

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ admitted \subseteq Edges
  /\ reported \subseteq Edges
  /\ judged \subseteq Edges

HubImportsOnlyEvents ==
  \A e \in admitted :
    e.from = Hub => e.to \in Mapped /\ e.module = "events"

CrossingsAreContracts ==
  \A e \in admitted :
    (e.from \in Mapped /\ e.to \in Mapped /\ e.from # e.to)
      => e.module \in Contracts

BreachesAreReported ==
  judged \ admitted = reported

====
