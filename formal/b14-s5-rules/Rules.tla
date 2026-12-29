----------------------------- MODULE Rules -----------------------------
EXTENDS Naturals

VARIABLES locked, held, earlier, stale, status, requested, writes, audits,
          value, edited, undone, deliveries

facts == <<locked, held, earlier>>
run == <<status, requested, writes, audits>>
row == <<value, edited, undone>>
vars == <<facts, stale, run, row, deliveries>>

Init ==
  /\ locked \in BOOLEAN /\ held \in BOOLEAN /\ earlier \in BOOLEAN
  /\ stale = FALSE /\ status = "preview" /\ requested = 0
  /\ writes = 0 /\ audits = 0 /\ deliveries = 0
  /\ value = "original" /\ edited = FALSE /\ undone = FALSE

Invalidate ==
  /\ status \in {"preview", "pending", "running"} /\ ~stale
  /\ stale' = TRUE
  /\ UNCHANGED <<facts, run, row, deliveries>>

Request ==
  /\ status = "preview" /\ ~stale
  /\ status' = "pending" /\ requested' = requested + 1
  /\ UNCHANGED <<facts, stale, writes, audits, row, deliveries>>

Start ==
  /\ status = "pending"
  /\ status' = "running"
  /\ UNCHANGED <<facts, stale, requested, writes, audits, row, deliveries>>

Apply ==
  /\ status = "running" /\ ~stale
  /\ status' = "completed"
  /\ writes' = IF locked \/ held \/ earlier THEN 0 ELSE writes + 1
  /\ value' = IF writes' = 1 THEN "applied" ELSE value
  /\ audits' = audits + 1
  /\ UNCHANGED <<facts, stale, requested, edited, undone, deliveries>>

Fail ==
  /\ status \in {"pending", "running"}
  /\ status' = "failed"
  /\ UNCHANGED <<facts, stale, requested, writes, audits, row, deliveries>>

Replay ==
  /\ status = "completed" /\ deliveries < 2
  /\ deliveries' = deliveries + 1
  /\ UNCHANGED <<facts, stale, run, row>>

Edit ==
  /\ status = "completed" /\ writes = 1 /\ ~edited /\ ~undone
  /\ edited' = TRUE /\ value' = "later"
  /\ UNCHANGED <<facts, stale, run, undone, deliveries>>

Undo ==
  /\ status = "completed" /\ value = "applied" /\ ~undone
  /\ undone' = TRUE /\ value' = "original"
  /\ UNCHANGED <<facts, stale, run, edited, deliveries>>

Next == Invalidate \/ Request \/ Start \/ Apply \/ Fail \/ Replay \/ Edit \/ Undo
        \/ (status = "failed" /\ UNCHANGED vars)
        \/ (status = "completed" /\ UNCHANGED vars)
        \/ (status = "preview" /\ stale /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ status \in {"preview", "pending", "running", "completed", "failed"}
  /\ value \in {"original", "applied", "later"}
  /\ requested \in 0..1 /\ writes \in 0..1 /\ audits \in 0..1
  /\ deliveries \in 0..2 /\ stale \in BOOLEAN /\ edited \in BOOLEAN /\ undone \in BOOLEAN
FirstMatch == earlier => writes = 0
Protected == (locked \/ held) => writes = 0
RevisionBound == stale => (writes = 0 /\ audits = 0)
AtomicRun ==
  /\ requested = IF status = "preview" THEN 0 ELSE 1
  /\ audits = IF status = "completed" THEN 1 ELSE 0
  /\ writes <= audits
  /\ (status = "completed" /\ ~locked /\ ~held /\ ~earlier) => writes = 1
  /\ deliveries > 0 => status = "completed"
UndoSafe ==
  /\ edited => (value = "later" /\ ~undone)
  /\ undone => (writes = 1 /\ value = "original")
  /\ (writes = 1 /\ ~undone /\ ~edited) => value = "applied"
  /\ writes = 0 => value = "original"
========================================================================
