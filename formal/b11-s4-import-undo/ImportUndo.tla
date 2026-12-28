---- MODULE ImportUndo ----
EXTENDS Naturals, FiniteSets

Rows == 1..4
Untouched == {1, 2}
Held == 3
AlreadyRemoved == 4
Live == 0
Later == 3
Commands == 1..2

VARIABLES status, authorised, stamp, marks, owned, replaced, undone, restored
vars == <<status, authorised, stamp, marks, owned, replaced, undone, restored>>

Init ==
  /\ status \in {"pending", "running", "failed", "completed"}
  /\ authorised \in BOOLEAN
  /\ stamp = Live
  /\ marks = [r \in Rows |-> IF r = AlreadyRemoved THEN 1 ELSE Live]
  /\ owned = {}
  /\ replaced = {}
  /\ undone = {}
  /\ restored = {}

Undo(cmd) ==
  /\ authorised /\ status = "completed" /\ stamp = Live
  /\ cmd = Cardinality(undone) + 1
  /\ stamp' = cmd
  /\ owned' = {r \in Untouched : marks[r] = Live}
  /\ marks' = [r \in Rows |-> IF r \in owned' THEN cmd ELSE marks[r]]
  /\ undone' = undone \cup {cmd}
  /\ UNCHANGED <<status, authorised, replaced, restored>>

Replace(r) ==
  /\ r \in owned /\ r \notin replaced
  /\ marks' = [marks EXCEPT ![r] = Later]
  /\ replaced' = replaced \cup {r}
  /\ UNCHANGED <<status, authorised, stamp, owned, undone, restored>>

Restore(cmd) ==
  /\ cmd \in undone /\ stamp = cmd
  /\ marks' = [r \in Rows |->
       IF r \in owned /\ marks[r] = cmd THEN Live ELSE marks[r]]
  /\ stamp' = Live
  /\ owned' = {}
  /\ restored' = restored \cup {cmd}
  /\ UNCHANGED <<status, authorised, replaced, undone>>

Next ==
  \/ \E cmd \in Commands : Undo(cmd) \/ Restore(cmd)
  \/ \E r \in Untouched : Replace(r)
  \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stamp \in 0..2 /\ marks \in [Rows -> 0..3]
  /\ owned \subseteq Untouched /\ replaced \subseteq Untouched
  /\ restored \subseteq undone /\ undone \subseteq Commands

AuthorisedOnly == undone # {} => (authorised /\ status = "completed")
SingleClaim == undone \ restored = IF stamp = Live THEN {} ELSE {stamp}
PreserveOtherMarks ==
  /\ marks[Held] = Live /\ marks[AlreadyRemoved] = 1
  /\ \A r \in replaced : marks[r] = Later
ExactRestore ==
  /\ (stamp = Live => owned = {})
  /\ \A r \in Untouched \ replaced : marks[r] = stamp
====
