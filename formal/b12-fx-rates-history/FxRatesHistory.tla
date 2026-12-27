---- MODULE FxRatesHistory ----
EXTENDS Naturals

Currencies == {"AUD", "JPY", "USD"}
LastDay == 3
Days == 1..LastDay
Runs == {"inline", "worker"}

VARIABLES day, stored, runs, loadedDay

vars == <<day, stored, runs, loadedDay>>

MaxOf(S) == IF S = {} THEN 0 ELSE CHOOSE m \in S : \A n \in S : n <= m
Frontiers == [c \in Currencies |-> MaxOf(stored[c])]
Active(r) == runs[r].stage \in {"backfill", "load"}

Idle == [stage |-> "idle", runDay |-> 0, fileDay |-> 0,
         frontier |-> [c \in Currencies |-> 0], nextDay |-> 1]

TypeOK ==
  /\ day \in Days
  /\ stored \in [Currencies -> SUBSET Days]
  /\ runs \in [Runs -> [stage : {"idle", "waiting", "backfill", "load"},
                        runDay : 0..LastDay, fileDay : 0..LastDay,
                        frontier : [Currencies -> 0..LastDay], nextDay : Days]]
  /\ loadedDay \in 0..LastDay

Init ==
  /\ day = 1
  /\ stored = [c \in Currencies |-> {}]
  /\ runs = [r \in Runs |-> Idle]
  /\ loadedDay = 0

Publish ==
  /\ day < LastDay
  /\ day' = day + 1
  /\ UNCHANGED <<stored, runs, loadedDay>>

Request(r, d) ==
  /\ runs[r].stage = "idle"
  /\ d <= day
  /\ runs' = [runs EXCEPT ![r].stage = "waiting", ![r].runDay = d]
  /\ UNCHANGED <<day, stored, loadedDay>>

Acquire(r, fileDay) ==
  /\ runs[r].stage = "waiting"
  /\ \A other \in Runs : ~Active(other)
  /\ fileDay <= runs[r].runDay
  /\ runs' = [runs EXCEPT ![r].stage = "backfill", ![r].fileDay = fileDay,
                          ![r].frontier = Frontiers]
  /\ UNCHANGED <<day, stored, loadedDay>>

BackfillCurrency(r, c) ==
  /\ runs[r].stage = "backfill"
  /\ 1 \notin stored[c]
  /\ runs[r].fileDay > 0
  /\ runs[r].fileDay >= runs[r].frontier[c]
  /\ stored' = [stored EXCEPT ![c] = @ \cup 1..runs[r].fileDay]
  /\ UNCHANGED <<day, runs, loadedDay>>

ReadFrontiers(r) ==
  /\ runs[r].stage = "backfill"
  /\ runs' = [runs EXCEPT ![r].stage = "load", ![r].frontier = Frontiers]
  /\ UNCHANGED <<day, stored, loadedDay>>

WriteLaterDay(r) ==
  LET run == runs[r] IN
  /\ run.stage = "load"
  /\ stored' = [c \in Currencies |-> stored[c] \cup
       {d \in {run.nextDay} : IF run.frontier[c] = 0 THEN d = run.runDay ELSE d > run.frontier[c]}]
  /\ IF run.nextDay = run.runDay
       THEN runs' = [runs EXCEPT ![r] = Idle] /\ loadedDay' = MaxOf({loadedDay, run.runDay})
       ELSE runs' = [runs EXCEPT ![r].nextDay = @ + 1] /\ UNCHANGED loadedDay
  /\ UNCHANGED day

FailRun(r) ==
  /\ Active(r)
  /\ runs' = [runs EXCEPT ![r] = Idle]
  /\ UNCHANGED <<day, stored, loadedDay>>

Next ==
  \/ Publish
  \/ \E r \in Runs :
      \/ \E d \in Days : Request(r, d)
      \/ \E fileDay \in 0..LastDay : Acquire(r, fileDay)
      \/ \E c \in Currencies : BackfillCurrency(r, c)
      \/ ReadFrontiers(r)
      \/ WriteLaterDay(r)
      \/ FailRun(r)

Spec == Init /\ [][Next]_vars

LoadReachesEachCurrency ==
  loadedDay > 0 => \A c \in Currencies : loadedDay \in stored[c]

WholeHistoryHasNoGap ==
  \A c \in Currencies : 1 \in stored[c] => stored[c] = 1..MaxOf(stored[c])

NoRateAfterItsDay ==
  \A c \in Currencies : \A d \in stored[c] : d <= day

====
