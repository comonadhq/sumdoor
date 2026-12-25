---- MODULE BaseRecompute ----
EXTENDS Naturals

Versions == 1..2
Currencies == {"old", "new"}
Snapshots == [version: Versions, currency: Currencies]

VARIABLES base, run, row, snapshot, locked, kept, child, seen, writer, held, stale, reported, late

vars == <<base, run, row, snapshot, locked, kept, child, seen, writer, held, stale, reported, late>>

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
  /\ stale \in BOOLEAN
  /\ reported \in BOOLEAN
  /\ late \in BOOLEAN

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
  /\ stale = FALSE
  /\ reported = FALSE
  /\ late = FALSE

ReadsFailed == run = "failed" \/ (run = "open" /\ stale)

StartRun ==
  /\ run \in {"none", "failed"}
  /\ child # "holding"
  /\ run' = "open"
  /\ child' = "waiting"
  /\ stale' = FALSE
  /\ reported' = FALSE
  /\ late' = FALSE
  /\ UNCHANGED <<base, row, snapshot, locked, kept, seen, writer, held>>

ChildLockRow ==
  /\ run = "open"
  /\ ~stale
  /\ child = "waiting"
  /\ child' = "holding"
  /\ seen' = row
  /\ late' = reported
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, writer, held, stale, reported>>

ChildConvert ==
  /\ child = "holding"
  /\ child' = "done"
  /\ snapshot' = IF locked THEN snapshot ELSE [version |-> seen, currency |-> "new"]
  /\ UNCHANGED <<base, run, row, locked, kept, seen, writer, held, stale, reported, late>>

WriterHoldSpace ==
  /\ writer = "idle"
  /\ writer' = "holding"
  /\ held' = base
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, child, seen, stale, reported, late>>

WriterChangeRow(v) ==
  /\ writer = "holding"
  /\ child # "holding"
  /\ writer' = "idle"
  /\ row' = v
  /\ snapshot' = IF locked THEN snapshot ELSE [version |-> v, currency |-> held]
  /\ UNCHANGED <<base, run, locked, kept, child, seen, held, stale, reported, late>>

LockByUser ==
  /\ ~locked
  /\ child # "holding"
  /\ locked' = TRUE
  /\ kept' = snapshot
  /\ UNCHANGED <<base, run, row, snapshot, child, seen, writer, held, stale, reported, late>>

SwitchSpace ==
  /\ run = "open"
  /\ ~stale
  /\ child = "done"
  /\ writer = "idle"
  /\ base' = "new"
  /\ run' = "completed"
  /\ snapshot' = IF locked THEN snapshot ELSE [version |-> row, currency |-> "new"]
  /\ UNCHANGED <<row, locked, kept, child, seen, writer, held, stale, reported, late>>

FailRun ==
  /\ run = "open"
  /\ child # "holding"
  /\ run' = "failed"
  /\ stale' = FALSE
  /\ UNCHANGED <<base, row, snapshot, locked, kept, child, seen, writer, held, reported, late>>

RunGoesStale ==
  /\ run = "open"
  /\ ~stale
  /\ stale' = TRUE
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, child, seen, writer, held, reported, late>>

RecordProgress ==
  /\ run = "open"
  /\ ~stale
  /\ child = "done"
  /\ stale' = FALSE
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, child, seen, writer, held, reported, late>>

ReadRun ==
  /\ ReadsFailed
  /\ reported' = TRUE
  /\ UNCHANGED <<base, run, row, snapshot, locked, kept, child, seen, writer, held, stale, late>>

Next ==
  \/ StartRun
  \/ ChildLockRow
  \/ ChildConvert
  \/ WriterHoldSpace
  \/ \E v \in Versions : WriterChangeRow(v)
  \/ LockByUser
  \/ SwitchSpace
  \/ FailRun
  \/ RunGoesStale
  \/ RecordProgress
  \/ ReadRun

Spec == Init /\ [][Next]_vars

RowsFollowSwitch == base = "new" /\ ~locked => snapshot.currency = "new"

SnapshotMatchesRow == ~locked => snapshot.version = row

LockKeepsSnapshot == locked => snapshot = kept

SwitchOnlyAtEnd == base = "new" <=> run = "completed"

FailedRunStaysFailed == reported => ReadsFailed

NoLateChild == ~late
====
