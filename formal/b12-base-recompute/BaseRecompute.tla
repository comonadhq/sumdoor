---- MODULE BaseRecompute ----
EXTENDS Naturals

Versions == 1..2
Currencies == {"old", "new"}
Snapshots == [version: Versions, currency: Currencies]

VARIABLES base, run, row, snapshot, locked, kept, child, seen, writer, held

vars == <<base, run, row, snapshot, locked, kept, child, seen, writer, held>>

TypeOK ==
  /\ base \in Currencies
  /\ run \in {"none", "open", "completed", "failed"}
  /\ row \in Versions
  /\ snapshot \in Snapshots
  /\ locked \in BOOLEAN
  /\ kept \in Snapshots
  /\ child \in {"waiting", "holding", "done"}
  /\ seen \in Versions
  /\ writer \in {"idle", "holding"}
  /\ held \in Currencies

Init ==
  /\ base = "old"
  /\ run = "none"
  /\ row = 1
  /\ snapshot = [version |-> 1, currency |-> "old"]
  /\ locked = FALSE
  /\ kept = [version |-> 1, currency |-> "old"]
  /\ child = "waiting"
  /\ seen = 1
  /\ writer = "idle"
  /\ held = "old"

StartRun ==
  /\ run \in {"none", "failed"}
  /\ child # "holding"
  /\ run' = "open"
  /\ child' = "waiting"
  /\ UNCHANGED <<base, row, snapshot, locked, kept, seen, writer, held>>

ChildLockRow ==
  /\ run = "open"
  /\ child = "waiting"
  /\ child' = "holding"
  /\ seen' = row
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, writer, held>>

ChildConvert ==
  /\ child = "holding"
  /\ child' = "done"
  /\ snapshot' = IF locked THEN snapshot ELSE [version |-> seen, currency |-> "new"]
  /\ UNCHANGED <<base, run, row, locked, kept, seen, writer, held>>

WriterHoldSpace ==
  /\ writer = "idle"
  /\ writer' = "holding"
  /\ held' = base
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, child, seen>>

WriterChangeRow(v) ==
  /\ writer = "holding"
  /\ child # "holding"
  /\ writer' = "idle"
  /\ row' = v
  /\ snapshot' = IF locked THEN snapshot ELSE [version |-> v, currency |-> held]
  /\ UNCHANGED <<base, run, locked, kept, child, seen, held>>

LockByUser ==
  /\ ~locked
  /\ child # "holding"
  /\ locked' = TRUE
  /\ kept' = snapshot
  /\ UNCHANGED <<base, run, row, snapshot, child, seen, writer, held>>

SwitchSpace ==
  /\ run = "open"
  /\ child = "done"
  /\ writer = "idle"
  /\ base' = "new"
  /\ run' = "completed"
  /\ snapshot' = IF locked THEN snapshot ELSE [version |-> row, currency |-> "new"]
  /\ UNCHANGED <<row, locked, kept, child, seen, writer, held>>

FailRun ==
  /\ run = "open"
  /\ child # "holding"
  /\ run' = "failed"
  /\ UNCHANGED <<base, row, snapshot, locked, kept, child, seen, writer, held>>

Next ==
  \/ StartRun
  \/ ChildLockRow
  \/ ChildConvert
  \/ WriterHoldSpace
  \/ \E v \in Versions : WriterChangeRow(v)
  \/ LockByUser
  \/ SwitchSpace
  \/ FailRun

Spec == Init /\ [][Next]_vars

RowsFollowSwitch == base = "new" /\ ~locked => snapshot.currency = "new"

SnapshotMatchesRow == ~locked => snapshot.version = row

LockKeepsSnapshot == locked => snapshot = kept

SwitchOnlyAtEnd == base = "new" <=> run = "completed"
====
