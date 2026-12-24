---- MODULE FxRatesHistory ----
EXTENDS Naturals

Currencies == {"GBP", "JPY", "USD"}
LastDay == 3
Days == 1..LastDay

VARIABLES day, stored, loading, runDay, frontier, loadedDay

vars == <<day, stored, loading, runDay, frontier, loadedDay>>

MaxOf(S) == IF S = {} THEN 0 ELSE CHOOSE m \in S : \A n \in S : n <= m

TypeOK ==
  /\ day \in Days
  /\ stored \in [Currencies -> SUBSET Days]
  /\ loading \in BOOLEAN
  /\ runDay \in 0..LastDay
  /\ frontier \in [Currencies -> 0..LastDay]
  /\ loadedDay \in 0..LastDay

Init ==
  /\ day = 1
  /\ stored = [c \in Currencies |-> {}]
  /\ loading = FALSE
  /\ runDay = 0
  /\ frontier = [c \in Currencies |-> 0]
  /\ loadedDay = 0

Publish ==
  /\ day < LastDay
  /\ day' = day + 1
  /\ UNCHANGED <<stored, loading, runDay, frontier, loadedDay>>

BackfillCurrency(c, fileDay) ==
  /\ 1 \notin stored[c]
  /\ fileDay <= day
  /\ fileDay >= MaxOf(stored[c])
  /\ loading => fileDay >= runDay - 1
  /\ stored' = [stored EXCEPT ![c] = @ \cup 1..fileDay]
  /\ UNCHANGED <<day, loading, runDay, frontier, loadedDay>>

ReadFrontiers ==
  /\ ~loading
  /\ loading' = TRUE
  /\ runDay' = day
  /\ frontier' = [c \in Currencies |-> MaxOf(stored[c])]
  /\ UNCHANGED <<day, stored, loadedDay>>

WriteLaterDays ==
  /\ loading
  /\ stored' = [c \in Currencies |-> stored[c] \cup
       (IF frontier[c] = 0 THEN {runDay} ELSE {d \in 1..runDay : d > frontier[c]})]
  /\ loading' = FALSE
  /\ loadedDay' = runDay
  /\ UNCHANGED <<day, runDay, frontier>>

FailLoad ==
  /\ loading
  /\ loading' = FALSE
  /\ UNCHANGED <<day, stored, runDay, frontier, loadedDay>>

Finished ==
  /\ day = LastDay
  /\ UNCHANGED vars

Next ==
  \/ Publish
  \/ \E c \in Currencies, fileDay \in Days : BackfillCurrency(c, fileDay)
  \/ ReadFrontiers
  \/ WriteLaterDays
  \/ FailLoad
  \/ Finished

Spec == Init /\ [][Next]_vars

LoadReachesEachCurrency ==
  loadedDay > 0 => \A c \in Currencies : loadedDay \in stored[c]

WholeHistoryHasNoGap ==
  \A c \in Currencies : 1 \in stored[c] => stored[c] = 1..MaxOf(stored[c])

NoRateAfterItsDay ==
  \A c \in Currencies : \A d \in stored[c] : d <= day

====
