---- MODULE Detector ----
EXTENDS Naturals, FiniteSets

VARIABLES stage, n, amount, cadence, elapsed, choice, hint,
          seen, members, count, status, corroborated

inputs == <<n, amount, cadence, elapsed, choice, hint>>
result == <<members, count, status, corroborated>>
vars == <<stage, inputs, seen, result>>
Choices == {"suggest", "off", "dismissed", "muted"}
Statuses == {"none", "early", "mature", "tombstoned", "muted"}
Period == IF cadence = "annual" THEN 366 ELSE 30
Rows == (1..n) \cup {4, 5, 6}
Canonical == {id \in Rows : id # 5 /\ id # 6}
Target(id) == IF id = 4 THEN "card" ELSE "loan"
Payer(id) == IF id = 3 THEN "new" ELSE "old"
Price(id) == IF n > 1 /\ id = n THEN amount ELSE 100
Expected == IF choice = "off" THEN {}
            ELSE IF n > 1 /\ amount > 125 THEN 1..(n-1)
            ELSE 1..n
Eligible == count >= 2 /\ choice \notin {"off", "dismissed"}
Late == 2 * elapsed > 3 * Period

Init ==
  /\ stage = "start" /\ n \in 0..3 /\ amount \in {100, 125, 126}
  /\ cadence \in {"monthly", "annual"}
  /\ elapsed \in {0, (3 * Period) \div 2, (3 * Period) \div 2 + 1}
  /\ choice \in Choices /\ hint \in {"absent", "other", "match"}
  /\ seen = {} /\ members = {} /\ count = 0
  /\ status = "none" /\ corroborated = FALSE

Read ==
  /\ stage = "start" /\ stage' = "read"
  /\ seen' = IF choice = "off" THEN {} ELSE Canonical
  /\ UNCHANGED <<inputs, result>>

Replay ==
  /\ stage = "read" /\ stage' = "replayed"
  /\ seen' = IF choice = "off" THEN seen ELSE seen \cup Canonical
  /\ UNCHANGED <<inputs, result>>

Cluster ==
  /\ stage = "replayed" /\ stage' = "grouped"
  /\ members' = {id \in seen : Target(id) = "loan" /\ 100 * (Price(id) - 100) <= 25 * 100}
  /\ count' = Cardinality(members')
  /\ UNCHANGED <<inputs, seen, status, corroborated>>

Classify ==
  /\ stage = "grouped" /\ stage' = "classified"
  /\ status' = CASE ~Eligible -> "none"
                    [] Eligible /\ choice = "muted" -> "muted"
                    [] OTHER -> IF Late THEN "tombstoned"
                                ELSE IF count >= 3 \/ cadence = "annual" THEN "mature" ELSE "early"
  /\ UNCHANGED <<inputs, seen, members, count, corroborated>>

Corroborate ==
  /\ stage = "classified" /\ stage' = "done"
  /\ corroborated' = (hint = "match" /\ status # "none")
  /\ count' = count
  /\ UNCHANGED <<inputs, seen, members, status>>

Next == Read \/ Replay \/ Cluster \/ Classify \/ Corroborate \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ stage \in {"start","read","replayed","grouped","classified","done"}
          /\ choice \in Choices /\ seen \subseteq Rows /\ members \subseteq seen
          /\ count \in Nat /\ status \in Statuses /\ corroborated \in BOOLEAN
OneDebit == stage # "start" =>
             seen = (IF choice = "off" THEN {} ELSE (1..n) \cup {4})
Membership == stage \in {"grouped","classified","done"} =>
              /\ members = Expected
              /\ (choice # "off" /\ n = 3 /\ amount <= 125 =>
                  {Payer(id) : id \in members} = {"new","old"})
HistoryOnly == /\ count = Cardinality(members)
               /\ (corroborated = (stage = "done" /\ hint = "match" /\ status # "none"))
Decisions == stage \in {"classified","done"} =>
             /\ (status = "none") = (choice \in {"off","dismissed"} \/ Cardinality(Expected) < 2)
             /\ (status = "muted") = (choice = "muted" /\ Cardinality(Expected) >= 2)
Lifecycle == stage \in {"classified","done"} /\ choice = "suggest" /\ count >= 2 =>
             /\ (status = "tombstoned") = (elapsed > (3 * Period) \div 2)
             /\ (~Late => (status = "early") = (count = 2 /\ cadence = "monthly"))
             /\ (~Late => (status = "mature") = (count = 3 \/ cadence = "annual"))
====
