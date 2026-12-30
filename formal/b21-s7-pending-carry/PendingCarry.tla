---- MODULE PendingCarry ----
EXTENDS Naturals

VARIABLES owner, first, scenario, parts, amountLock, fxLock, rate, live,
          arrived, attempts, deliveries, hidden, edits, parent, amount, fx,
          review, moves, expired, notices, lifecycle, otherMoves

inputs == <<owner, first, scenario, parts, amountLock, fxLock, rate, live>>
money == <<parent, amount, fx>>
ledger == <<hidden, edits, money, review, moves, lifecycle, otherMoves>>
effects == <<expired, notices>>
vars == <<inputs, arrived, attempts, deliveries, ledger, effects>>
both == {"pending", "posted"}
same == scenario = "modify"
target == CASE scenario = "tip" -> 125
            [] scenario = "large" -> 126
            [] scenario \in {"named", "modify", "changedLeg", "changedFee"} -> 150
            [] OTHER -> 100
initial == IF parts THEN (IF same THEN "active" ELSE "pending") ELSE "none"
ready == fxLock \/ rate
changed == target # 100
eligible == scenario \in {"equal", "tip", "named", "authorized"}
refusals == {"opposite", "conflict", "changedLeg", "changedFee", "invalidDate"}
refused == scenario \in refusals
original == <<FALSE, FALSE, <<initial, 100, "old">>, "none", 0, both, 0>>
snapshot == IF fxLock THEN "old" ELSE "dated"

Init ==
  /\ owner \in BOOLEAN /\ first \in both
  /\ scenario \in {"equal", "tip", "large", "named", "tie", "claimed", "modify", "authorized"} \cup refusals
  /\ parts \in BOOLEAN /\ amountLock \in BOOLEAN /\ fxLock \in BOOLEAN
  /\ rate \in BOOLEAN /\ live \in BOOLEAN
  /\ lifecycle = both /\ otherMoves = 0
  /\ arrived = {first} /\ attempts = 0 /\ deliveries = 0
  /\ hidden = FALSE /\ edits = FALSE /\ moves = 0
  /\ parent = initial /\ amount = 100 /\ fx = "old"
  /\ review = "none" /\ expired = 0 /\ notices = 0

Arrive ==
  /\ arrived # both /\ arrived' = both
  /\ UNCHANGED <<inputs, attempts, deliveries, ledger, effects>>

Attempt ==
  /\ arrived = both /\ attempts < 2 /\ attempts' = attempts + 1
  /\ UNCHANGED <<inputs, arrived, deliveries, effects>>

Carry ==
  /\ Attempt /\ ~same
  /\ UNCHANGED lifecycle
  /\ otherMoves' = IF owner /\ refused /\ otherMoves = 0 THEN 1 ELSE otherMoves
  /\ IF owner /\ eligible /\ ready /\ ~hidden
     THEN /\ hidden' = TRUE /\ edits' = TRUE /\ moves' = moves + 1
          /\ parent' = IF parts /\ ~changed THEN "posted" ELSE parent
          /\ amount' = target /\ fx' = snapshot
          /\ review' = IF changed THEN "stale" ELSE "none"
     ELSE /\ UNCHANGED <<hidden, edits, moves, money>>
          /\ review' = CASE owner /\ scenario = "tie" -> "tie"
                            [] owner /\ refused -> "refused"
                            [] OTHER -> review

Modify ==
  /\ Attempt /\ same
  /\ UNCHANGED <<hidden, edits, moves, parent, lifecycle, otherMoves>>
  /\ IF owner /\ ~amountLock /\ amount # target
     THEN IF parts
          THEN /\ review' = "stale" /\ UNCHANGED <<amount, fx>>
          ELSE /\ amount' = IF ready THEN target ELSE amount
               /\ fx' = IF ready THEN snapshot ELSE fx
               /\ UNCHANGED review
     ELSE UNCHANGED <<amount, fx, review>>

Deliver ==
  /\ deliveries < attempts /\ deliveries' = deliveries + 1
  /\ expired' = IF hidden /\ expired = 0 THEN 1 ELSE expired
  /\ notices' = IF live /\ review \in {"tie", "stale"} /\ notices = 0 THEN 1 ELSE notices
  /\ UNCHANGED <<inputs, arrived, attempts, ledger>>

Next == Arrive \/ Carry \/ Modify \/ Deliver \/ (deliveries = 2 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Isolation == ~owner => ledger = original /\ effects = <<0, 0>>
Selection ==
  /\ hidden = (attempts > 0 /\ owner /\ eligible /\ ready)
  /\ (owner /\ attempts > 0 /\ scenario = "tie" => review = "tie" /\ lifecycle = both)
  /\ (owner /\ attempts > 0 /\ refused =>
        review = "refused" /\ lifecycle = both /\ money = <<initial, 100, "old">>)
  /\ otherMoves = (IF owner /\ attempts > 0 /\ refused THEN 1 ELSE 0)
  /\ (hidden => amount = target /\ (review = "stale") = changed)
ExactSum ==
  /\ (parent # "none") = parts
  /\ (parent \in {"posted", "active"} => amount = 100)
  /\ (parts /\ hidden /\ ~changed => parent = "posted")
  /\ (parts /\ hidden /\ changed => parent = "pending")
Locks ==
  /\ (fxLock => fx = "old")
  /\ (hidden => fx = snapshot)
  /\ (same /\ amountLock => ledger = original)
  /\ (same /\ owner /\ ~amountLock /\ attempts > 0 =>
      IF parts THEN amount = 100 /\ review = "stale" /\ fx = "old"
      ELSE IF ready THEN amount = target /\ fx = snapshot ELSE ledger = original)
Once == edits = hidden /\ moves = (IF hidden THEN 1 ELSE 0)
Delivery ==
  /\ expired = (IF deliveries > 0 /\ hidden THEN 1 ELSE 0)
  /\ notices = (IF deliveries > 0 /\ review \in {"tie", "stale"} /\ live THEN 1 ELSE 0)
Completion == <>(deliveries = 2)
====
