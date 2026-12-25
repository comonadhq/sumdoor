---- MODULE Snapshots ----
EXTENDS Integers, FiniteSets

Dates == 1..2
None == 0
MaxWrites == 3
MaxFailures == 1

VARIABLES
  commits,
  waiting,
  rolling,
  seen,
  rolled,
  held,
  latestDone,
  failures,
  stale,
  wrote,
  recorded,
  events

vars == <<commits, waiting, rolling, seen, rolled, held, latestDone, failures, stale, wrote, recorded, events>>

Later(a, b) == IF a > b THEN a ELSE b

Runs == waiting[1] + waiting[2] + Cardinality(rolling)

Init ==
  /\ commits = 0
  /\ waiting = [d \in Dates |-> 0]
  /\ rolling = {}
  /\ seen = 0
  /\ rolled = 0
  /\ held = None
  /\ latestDone = None
  /\ failures = 0
  /\ stale = FALSE
  /\ wrote = 0
  /\ recorded = 0
  /\ events = 0

CommitWrite(d) ==
  /\ commits < MaxWrites
  /\ commits' = commits + 1
  /\ waiting' = [waiting EXCEPT ![d] = @ + 1]
  /\ UNCHANGED <<rolling, seen, rolled, held, latestDone, failures, stale, wrote, recorded, events>>

TakeLock(d) ==
  /\ rolling = {}
  /\ waiting[d] > 0
  /\ waiting' = [waiting EXCEPT ![d] = @ - 1]
  /\ rolling' = {d}
  /\ seen' = commits
  /\ UNCHANGED <<commits, rolled, held, latestDone, failures, stale, wrote, recorded, events>>

CommitRoll(d) ==
  /\ d \in rolling
  /\ rolling' = rolling \ {d}
  /\ rolled' = seen
  /\ held' = Later(held, d)
  /\ latestDone' = Later(latestDone, d)
  /\ stale' = FALSE
  /\ LET changes == rolled # seen \/ held' # held IN
       /\ wrote' = IF changes THEN wrote + 1 ELSE wrote
       /\ recorded' = IF changes THEN recorded + 1 ELSE recorded
  /\ UNCHANGED <<commits, waiting, seen, failures, events>>

FailRoll(d) ==
  /\ d \in rolling
  /\ failures < MaxFailures
  /\ failures' = failures + 1
  /\ rolling' = rolling \ {d}
  /\ stale' = TRUE
  /\ UNCHANGED <<commits, waiting, seen, rolled, held, latestDone, wrote, recorded, events>>

StartAgain(d) ==
  /\ stale
  /\ Runs = 0
  /\ waiting' = [waiting EXCEPT ![d] = @ + 1]
  /\ UNCHANGED <<commits, rolling, seen, rolled, held, latestDone, failures, stale, wrote, recorded, events>>

EmitEvent ==
  /\ recorded > 0
  /\ recorded' = recorded - 1
  /\ events' = events + 1
  /\ UNCHANGED <<commits, waiting, rolling, seen, rolled, held, latestDone, failures, stale, wrote>>

Rest ==
  UNCHANGED vars

Next ==
  \/ \E d \in Dates : CommitWrite(d)
  \/ \E d \in Dates : TakeLock(d)
  \/ \E d \in Dates : CommitRoll(d)
  \/ \E d \in Dates : FailRoll(d)
  \/ \E d \in Dates : StartAgain(d)
  \/ EmitEvent
  \/ Rest

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ commits \in 0..MaxWrites
  /\ waiting \in [Dates -> 0..(MaxWrites + 1)]
  /\ rolling \subseteq Dates
  /\ seen \in 0..MaxWrites
  /\ rolled \in 0..MaxWrites
  /\ held \in Dates \cup {None}
  /\ latestDone \in Dates \cup {None}
  /\ failures \in 0..MaxFailures
  /\ stale \in BOOLEAN
  /\ wrote \in 0..(MaxWrites + 2)
  /\ recorded \in 0..(MaxWrites + 2)
  /\ events \in 0..(MaxWrites + 2)

OneRunRollsASpace ==
  Cardinality(rolling) <= 1

LatestDayStays ==
  held = latestDone

LastWriteIsRolled ==
  Runs = 0 /\ ~stale => rolled = commits

EachWritingRunIsRecorded ==
  events + recorded = wrote

====
