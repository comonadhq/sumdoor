---- MODULE DatabaseImports ----
EXTENDS Naturals

CONSTANT AllowForeign
Contexts == {"Access", "Ledger"}
Tables == {"spaces", "accounts", "currencies", "newTable"}
Queries == {"queries/accounts", "queries/db", "queries/new"}
Contracts == {"read-contracts", "events"}

Owner(target) ==
  CASE target = "spaces" -> "Access"
    [] target \in {"accounts", "queries/accounts"} -> "Ledger"
    [] target \in {"currencies", "queries/db"} -> "shared"
    [] OTHER -> "unmapped"

Imports ==
  { [target |-> t, owner |-> Owner(t)] : t \in Tables \cup Queries }
  \cup [target : Contracts \cup {"service"}, owner : Contexts]

VARIABLES caller, edge, verdict
vars == <<caller, edge, verdict>>

Init ==
  /\ caller \in Contexts
  /\ edge \in Imports
  /\ verdict = "pending"

Decide ==
  /\ verdict = "pending"
  /\ UNCHANGED <<caller, edge>>
  /\ LET direct == edge.target \in Tables \cup Queries
         local == edge.owner = caller
         permit == IF direct
                   THEN edge.owner # "unmapped" /\ (local \/ edge.owner = "shared" \/ AllowForeign)
                   ELSE local \/ edge.target \in Contracts
     IN verdict' = IF permit THEN "admit" ELSE "report"

Next == Decide \/ (verdict # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ caller \in Contexts
  /\ edge \in Imports
  /\ verdict \in {"pending", "admit", "report"}

MappedOnly ==
  verdict = "admit" => edge.target \notin {"newTable", "queries/new"}

ForeignReadsRefused ==
  verdict = "admit" /\ edge.owner \in Contexts \ {caller} => edge.target \in Contracts

ContractsAdmitted ==
  verdict # "pending" /\ edge.target \in Contracts => verdict = "admit"

OwnerAndSharedAdmitted ==
  verdict # "pending" /\ (edge.owner = caller \/ edge.target \in {"queries/db", "currencies"})
    => verdict = "admit"
====
