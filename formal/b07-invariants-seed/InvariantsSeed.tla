---- MODULE InvariantsSeed ----
EXTENDS Integers, FiniteSets

Directories == {"ledger", "fx", "notifications", "jobs", "unmapped"}
Modules == {"events", "read-contracts", "registry"}
Contracts == {"events", "read-contracts"}
Outside == {"jobs"}
SeedIds == {"account", "transaction"}
RowStates == {"absent", "seeded", "edited"}

Context(d) ==
  CASE d \in {"ledger", "fx"} -> "Ledger"
    [] d = "notifications" -> "Notifications & Audit"
    [] OTHER -> "none"

Edges == [from : Directories, to : Directories, module : Modules]

Admissible(e) ==
  \/ e.from \in Outside
  \/ e.to \in Outside
  \/ e.from = e.to
  \/ /\ Context(e.from) # "none"
     /\ Context(e.to) # "none"
     /\ (Context(e.from) = Context(e.to) \/ e.module \in Contracts)

VARIABLES
  admitted,
  reported,
  judged,
  rows,
  edits

vars == <<admitted, reported, judged, rows, edits>>

Init ==
  /\ admitted = {}
  /\ reported = {}
  /\ judged = {}
  /\ rows = [id \in SeedIds |-> "absent"]
  /\ edits = {}

AdmitImport(e) ==
  /\ Cardinality(judged) < 2
  /\ Admissible(e)
  /\ admitted' = admitted \cup {e}
  /\ judged' = judged \cup {e}
  /\ UNCHANGED <<reported, rows, edits>>

ReportBreach(e) ==
  /\ Cardinality(judged) < 2
  /\ ~Admissible(e)
  /\ reported' = reported \cup {e}
  /\ judged' = judged \cup {e}
  /\ UNCHANGED <<admitted, rows, edits>>

RunSeed ==
  /\ rows' = [id \in SeedIds |-> IF rows[id] = "absent" THEN "seeded" ELSE rows[id]]
  /\ UNCHANGED <<admitted, reported, judged, edits>>

EditRow(id) ==
  /\ rows[id] # "absent"
  /\ rows' = [rows EXCEPT ![id] = "edited"]
  /\ edits' = edits \cup {id}
  /\ UNCHANGED <<admitted, reported, judged>>

Next ==
  \/ \E e \in Edges : AdmitImport(e) \/ ReportBreach(e)
  \/ RunSeed
  \/ \E id \in SeedIds : EditRow(id)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ admitted \subseteq Edges
  /\ reported \subseteq Edges
  /\ rows \in [SeedIds -> RowStates]
  /\ edits \subseteq SeedIds

CrossingsAreContracts ==
  \A e \in admitted :
    (e.from \notin Outside /\ e.to \notin Outside /\ Context(e.from) # Context(e.to))
      => e.module \in Contracts

BreachesAreReported ==
  judged \ admitted = reported

ReplayKeepsStoredRows ==
  \A id \in edits : rows[id] = "edited"

====
