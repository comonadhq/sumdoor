---- MODULE AccountDoors ----
EXTENDS Integers

Classifications == {"asset", "liability"}
Holders == {"none", "door"}
Importers == {"context", "emission"}
Modules == {"emission", "events", "outside", "service"}
MaxCommits == 3

Edges == [from : Importers, to : Modules]

EmissionAdmits(e) ==
  \/ /\ e.from = "context"
     /\ e.to \in {"emission", "outside"}
  \/ /\ e.from = "emission"
     /\ e.to = "events"

VARIABLES
  classification,
  classAtFirstRow,
  hasRows,
  holder,
  sawRows,
  commits,
  pending,
  audits,
  admitted

vars == <<classification, classAtFirstRow, hasRows, holder, sawRows, commits, pending, audits, admitted>>

Init ==
  /\ classification = "asset"
  /\ classAtFirstRow = "asset"
  /\ hasRows = FALSE
  /\ holder = "none"
  /\ sawRows = FALSE
  /\ commits = 0
  /\ pending = 0
  /\ audits = 0
  /\ admitted = {}

LockAccount ==
  /\ holder = "none"
  /\ holder' = "door"
  /\ sawRows' = hasRows
  /\ UNCHANGED <<classification, classAtFirstRow, hasRows, commits, pending, audits, admitted>>

CommitChange(c) ==
  /\ holder = "door"
  /\ commits < MaxCommits
  /\ ~sawRows
  /\ c # classification
  /\ classification' = c
  /\ holder' = "none"
  /\ commits' = commits + 1
  /\ pending' = pending + 1
  /\ UNCHANGED <<classAtFirstRow, hasRows, sawRows, audits, admitted>>

RollBack ==
  /\ holder = "door"
  /\ holder' = "none"
  /\ UNCHANGED <<classification, classAtFirstRow, hasRows, sawRows, commits, pending, audits, admitted>>

InsertRow ==
  /\ holder = "none"
  /\ ~hasRows
  /\ hasRows' = TRUE
  /\ classAtFirstRow' = classification
  /\ UNCHANGED <<classification, holder, sawRows, commits, pending, audits, admitted>>

EmitActivity ==
  /\ pending > 0
  /\ pending' = pending - 1
  /\ audits' = audits + 1
  /\ UNCHANGED <<classification, classAtFirstRow, hasRows, holder, sawRows, commits, admitted>>

AdmitImport(e) ==
  /\ EmissionAdmits(e)
  /\ e \notin admitted
  /\ admitted' = admitted \cup {e}
  /\ UNCHANGED <<classification, classAtFirstRow, hasRows, holder, sawRows, commits, pending, audits>>

Next ==
  \/ LockAccount
  \/ \E c \in Classifications : CommitChange(c)
  \/ RollBack
  \/ InsertRow
  \/ EmitActivity
  \/ \E e \in Edges : AdmitImport(e)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ classification \in Classifications
  /\ classAtFirstRow \in Classifications
  /\ hasRows \in BOOLEAN
  /\ holder \in Holders
  /\ sawRows \in BOOLEAN
  /\ commits \in 0..MaxCommits
  /\ pending \in 0..MaxCommits
  /\ audits \in 0..MaxCommits
  /\ admitted \subseteq Edges

RowsFixClassification ==
  hasRows => classification = classAtFirstRow

EachCommitIsAudited ==
  audits + pending = commits

EmissionReadsEventsOnly ==
  \A e \in admitted : e.from = "emission" => e.to = "events"

====
