---- MODULE Merge ----
EXTENDS Naturals, FiniteSets

VARIABLES principal, confirmed, pair, affected, locked, preference,
          stage, counts, audit, status, target, logo, original,
          reports, cursor, moved, emitted

request == <<principal, confirmed, pair, affected, locked, preference>>
directory == <<audit, status, target, logo, original>>
job == <<cursor, moved, emitted>>
vars == <<request, stage, counts, directory, reports, job>>
Spaces == 1..3
Rows == 1..4
Owner(i) == IF i <= 3 THEN 1 ELSE 2
Source == {i \in Rows : Owner(i) \in affected}
Movable == Source \ locked
Committed == stage \in {"running", "complete"}
Allowed == principal = "governorAAL2" /\ confirmed /\ pair = "approvedDistinct"
Floor(n) == IF n >= 3 THEN {n} ELSE {}
Before == IF preference THEN "winner" ELSE "absent"
After == IF preference THEN "winner" ELSE "copy"
Empty == [s \in Spaces |-> {}]

Init ==
  /\ principal \in {"owner", "governorAAL1", "governorAAL2", "support", "key", "oauth"}
  /\ confirmed \in BOOLEAN
  /\ pair \in {"approvedDistinct", "same", "invalid", "cycle"}
  /\ affected \in SUBSET Spaces
  /\ locked \in SUBSET Source
  /\ preference \in BOOLEAN
  /\ stage = "request" /\ counts = <<{}, {}>>
  /\ audit = FALSE /\ status = "approved" /\ target = "none"
  /\ logo = Before /\ original = TRUE
  /\ reports = Empty /\ cursor = 0 /\ moved = {}
  /\ emitted = [i \in Rows |-> 0]

Review ==
  /\ stage = "request"
  /\ stage' = IF Allowed THEN "ready" ELSE "denied"
  /\ counts' = IF principal = "governorAAL2"
               THEN <<Floor(Cardinality(affected)), Floor(Cardinality(Source))>>
               ELSE <<{}, {}>>
  /\ UNCHANGED <<request, directory, reports, job>>

Prepare ==
  /\ stage = "ready" /\ stage' = "prepared" /\ logo' = After
  /\ UNCHANGED <<request, counts, audit, status, target, original, reports, job>>

Rollback ==
  /\ stage = "prepared" /\ stage' = "aborted" /\ logo' = Before
  /\ UNCHANGED <<request, counts, audit, status, target, original, reports, job>>

Commit ==
  /\ stage = "prepared" /\ stage' = "running"
  /\ audit' = TRUE /\ status' = "retired" /\ target' = "winner"
  /\ reports' = [s \in Spaces |-> IF s \in affected
                  THEN {<<"platform", {i \in locked : Owner(i) = s}>>} ELSE {}]
  /\ UNCHANGED <<request, counts, logo, original, job>>

Cleanup ==
  /\ Committed /\ original /\ original' = FALSE
  /\ UNCHANGED <<request, stage, counts, audit, status, target, logo, reports, job>>

Batch ==
  /\ stage = "running"
  /\ LET page == IF cursor = 0 THEN {1,2} ELSE IF cursor = 1 THEN {3} ELSE {4}
         fresh == (page \cap Source) \ (moved \cup locked)
     IN /\ moved' = moved \cup fresh
        /\ emitted' = [i \in Rows |-> IF i \in fresh THEN emitted[i] + 1 ELSE emitted[i]]
  /\ cursor' = cursor + 1
  /\ stage' = IF cursor' = 3 THEN "complete" ELSE "running"
  /\ UNCHANGED <<request, counts, directory, reports>>

Restart ==
  /\ Committed /\ cursor > 0 /\ stage' = "running" /\ cursor' = 0
  /\ UNCHANGED <<request, counts, directory, reports, moved, emitted>>

Next == Review \/ Prepare \/ Rollback \/ Commit \/ Cleanup \/ Batch \/ Restart
        \/ (stage \in {"denied", "aborted"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Authority == (stage \in {"ready","prepared","running","complete"} => Allowed)
             /\ (audit = Committed)
Retirement == (status = IF Committed THEN "retired" ELSE "approved")
              /\ (target = IF Committed THEN "winner" ELSE "none")
Privacy == /\ (principal # "governorAAL2" => counts = <<{}, {}>>)
           /\ \A k \in 1..2 :
                LET n == IF k = 1 THEN Cardinality(affected) ELSE Cardinality(Source)
                IN counts[k] = IF n < 3 \/ principal # "governorAAL2" \/ stage = "request"
                               THEN {} ELSE {n}
Storage == /\ (~Committed => original)
           /\ (logo = IF Committed \/ stage = "prepared" THEN After ELSE Before)
Isolation == \A s \in Spaces :
               IF Committed /\ s \in affected
               THEN reports[s] = {<<"platform", {i \in locked : Owner(i) = s}>>}
               ELSE reports[s] = {}
Locks == moved \subseteq Movable
Replay == /\ (moved # {} => Committed)
          /\ (stage = "complete" => moved = Movable)
          /\ \A i \in Rows : emitted[i] = IF i \in moved THEN 1 ELSE 0
====
