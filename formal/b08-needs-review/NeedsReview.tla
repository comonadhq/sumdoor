---- MODULE NeedsReview ----
EXTENDS FiniteSets, Integers

Statuses == {"needs_review", "posted"}
Statements == 1..2
Sections == {"lane A", "lane B"}

VARIABLES
  known,
  status,
  divided,
  locker,
  clearing,
  dividing,
  landed,
  pending,
  insert,
  registered

row == <<known, status, divided, locker, clearing, dividing>>
batch == <<landed, pending, insert>>
vars == <<row, batch, registered>>

Init ==
  /\ known = TRUE
  /\ status = "needs_review"
  /\ divided = FALSE
  /\ locker = "none"
  /\ clearing = "idle"
  /\ dividing = "idle"
  /\ landed = {}
  /\ pending = {}
  /\ insert = "idle"
  /\ registered = {}

Free == locker = "none" /\ clearing = "idle" /\ dividing = "idle"

ChangeStatus(next) ==
  /\ Free
  /\ next = "needs_review" \/ known
  /\ status' = next
  /\ UNCHANGED <<known, divided, locker, clearing, dividing, batch, registered>>

StateAmount ==
  /\ Free
  /\ known' = TRUE
  /\ UNCHANGED <<status, divided, locker, clearing, dividing, batch, registered>>

RemoveSplits ==
  /\ Free
  /\ divided' = FALSE
  /\ UNCHANGED <<known, status, locker, clearing, dividing, batch, registered>>

WriteClear ==
  /\ clearing = "idle"
  /\ locker = "none"
  /\ status = "needs_review"
  /\ locker' = "clear"
  /\ clearing' = "written"
  /\ UNCHANGED <<known, status, divided, dividing, batch, registered>>

JudgeClear ==
  /\ clearing = "written"
  /\ IF divided
     THEN clearing' = "idle" /\ locker' = "none"
     ELSE clearing' = "judged" /\ UNCHANGED locker
  /\ UNCHANGED <<known, status, divided, dividing, batch, registered>>

CommitClear ==
  /\ clearing = "judged"
  /\ known' = FALSE
  /\ clearing' = "idle"
  /\ locker' = "none"
  /\ UNCHANGED <<status, divided, dividing, batch, registered>>

WriteSplit ==
  /\ dividing = "idle"
  /\ dividing' = "written"
  /\ UNCHANGED <<known, status, divided, locker, clearing, batch, registered>>

JudgeSplit ==
  /\ dividing = "written"
  /\ locker = "none"
  /\ IF known
     THEN dividing' = "judged" /\ locker' = "split"
     ELSE dividing' = "idle" /\ UNCHANGED locker
  /\ UNCHANGED <<known, status, divided, clearing, batch, registered>>

CommitSplit ==
  /\ dividing = "judged"
  /\ divided' = TRUE
  /\ dividing' = "idle"
  /\ locker' = "none"
  /\ UNCHANGED <<known, status, clearing, batch, registered>>

RunStatement(statement) ==
  /\ insert \in {"idle", "open"}
  /\ landed = {}
  /\ statement = Cardinality(pending) + 1
  /\ pending' = pending \cup {statement}
  /\ insert' = "open"
  /\ UNCHANGED <<row, landed, registered>>

RefuseStatement ==
  /\ insert = "open"
  /\ pending' = {}
  /\ insert' = "idle"
  /\ UNCHANGED <<row, landed, registered>>

CommitInsert ==
  /\ insert = "open"
  /\ pending = Statements
  /\ landed' = pending
  /\ pending' = {}
  /\ insert' = "done"
  /\ UNCHANGED <<row, registered>>

RegisterPosted(section) ==
  /\ registered = {}
  /\ registered' = {section}
  /\ UNCHANGED <<row, batch>>

Next ==
  \/ \E next \in Statuses : ChangeStatus(next)
  \/ StateAmount
  \/ RemoveSplits
  \/ WriteClear
  \/ JudgeClear
  \/ CommitClear
  \/ WriteSplit
  \/ JudgeSplit
  \/ CommitSplit
  \/ \E statement \in Statements : RunStatement(statement)
  \/ RefuseStatement
  \/ CommitInsert
  \/ \E section \in Sections : RegisterPosted(section)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ known \in BOOLEAN
  /\ status \in Statuses
  /\ divided \in BOOLEAN
  /\ locker \in {"none", "clear", "split"}
  /\ clearing \in {"idle", "written", "judged"}
  /\ dividing \in {"idle", "written", "judged"}
  /\ landed \subseteq Statements
  /\ pending \subseteq Statements
  /\ insert \in {"idle", "open", "done"}
  /\ registered \subseteq Sections

UnknownIsHeld ==
  known \/ status = "needs_review"

NoSplitOfAnUnknownAmount ==
  known \/ ~divided

BatchLandsWhole ==
  landed \in {{}, Statements}

PostedIsRegisteredOnce ==
  Cardinality(registered) <= 1

====
