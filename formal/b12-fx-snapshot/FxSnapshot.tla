---- MODULE FxSnapshot ----
EXTENDS Naturals

Versions == 1..3
Absent == 0

VARIABLES version, snapshot, rated, locked, kept, phase, seen

vars == <<version, snapshot, rated, locked, kept, phase, seen>>

TypeOK ==
  /\ version \in Versions
  /\ snapshot \in Versions \cup {Absent}
  /\ rated \in SUBSET Versions
  /\ locked \in BOOLEAN
  /\ kept \in Versions \cup {Absent}
  /\ phase \in {"idle", "listed", "holding"}
  /\ seen \in Versions

Init ==
  /\ version = 1
  /\ snapshot = Absent
  /\ rated = {}
  /\ locked = FALSE
  /\ kept = Absent
  /\ phase = "idle"
  /\ seen = 1

SnapshotOf(v) == IF v \in rated THEN v ELSE Absent

LandRate(v) ==
  /\ v \notin rated
  /\ rated' = rated \cup {v}
  /\ UNCHANGED <<version, snapshot, locked, kept, phase, seen>>

ChangeAndResnapshot(v) ==
  /\ phase # "holding"
  /\ version' = v
  /\ snapshot' = IF locked THEN snapshot ELSE SnapshotOf(v)
  /\ UNCHANGED <<rated, locked, kept, phase, seen>>

ChangeBlockedRow(v) ==
  /\ phase # "holding"
  /\ snapshot = Absent
  /\ version' = v
  /\ UNCHANGED <<snapshot, rated, locked, kept, phase, seen>>

LockByUser ==
  /\ phase # "holding"
  /\ ~locked
  /\ locked' = TRUE
  /\ kept' = snapshot
  /\ UNCHANGED <<version, snapshot, rated, phase, seen>>

ListAbsentRow ==
  /\ phase = "idle"
  /\ snapshot = Absent
  /\ phase' = "listed"
  /\ seen' = version
  /\ UNCHANGED <<version, snapshot, rated, locked, kept>>

LockRowAndRead ==
  /\ phase = "listed"
  /\ phase' = "holding"
  /\ seen' = version
  /\ UNCHANGED <<version, snapshot, rated, locked, kept>>

FillRow ==
  /\ phase = "holding"
  /\ snapshot' = IF snapshot = Absent /\ ~locked THEN SnapshotOf(seen) ELSE snapshot
  /\ phase' = "idle"
  /\ UNCHANGED <<version, rated, locked, kept, seen>>

Next ==
  \/ \E v \in Versions : LandRate(v)
  \/ \E v \in Versions : ChangeAndResnapshot(v)
  \/ \E v \in Versions : ChangeBlockedRow(v)
  \/ LockByUser
  \/ ListAbsentRow
  \/ LockRowAndRead
  \/ FillRow

Spec == Init /\ [][Next]_vars

SnapshotMatchesRow == ~locked => snapshot \in {Absent, version}

NoSnapshotWithoutRate == snapshot # Absent => snapshot \in rated

LockKeepsSnapshot == locked => snapshot = kept
====
