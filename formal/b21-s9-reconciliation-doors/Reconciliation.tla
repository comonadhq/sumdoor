---- MODULE Reconciliation ----
EXTENDS Integers, FiniteSets

VARIABLES cards, limited, offset, stage, visible, total, figures, oldest,
          role, history, debt, supplied, outcome, difference, marks, writes, audits

kinds == {"duplicate", "transfer", "splits", "held", "receipt", "recurring"}
money == {"duplicate", "transfer", "splits", "held"}
inputs == <<cards, limited, offset, role, history, debt, supplied>>
review == <<visible, total, figures, oldest>>
record == <<outcome, difference, marks, writes>>
vars == <<inputs, stage, review, record, audits>>
ages == [k \in kinds |-> IF k = "receipt" THEN 2 ELSE 1]
shown == IF limited THEN cards \cap {"duplicate", "splits", "held"} ELSE cards
page == IF offset < Cardinality(shown) THEN 1 ELSE 0
balance == 5 + (IF debt THEN -1 ELSE 1) * (-2)
canonical == {"purchase", "mirror", "loser", "later"} \ {"mirror", "loser"}
covered == canonical \ {"later"}

Init ==
  /\ \/ /\ role = "queue" /\ cards \in SUBSET kinds
        /\ limited \in BOOLEAN /\ offset \in 0..6
        /\ history = "none" /\ debt = FALSE /\ supplied = 0
     \/ /\ role \in {"owner", "foreign", "reader", "foreignDocument"}
        /\ history \in {"complete", "shallow", "absent", "held"}
        /\ debt \in BOOLEAN /\ supplied \in {3,5,7}
        /\ cards = {} /\ limited = FALSE /\ offset = 0
  /\ stage = "start" /\ visible = 0 /\ total = 0 /\ figures = 0 /\ oldest = 0
  /\ outcome = "none" /\ difference = "absent" /\ marks = {} /\ writes = 0 /\ audits = 0

Project ==
  /\ stage = "start" /\ role = "queue"
  /\ total' = Cardinality(cards)
  /\ figures' = Cardinality(cards \cap money)
  /\ oldest' = IF cards = {} THEN 0 ELSE IF "receipt" \in cards THEN 2 ELSE 1
  /\ visible' = page /\ stage' = "done"
  /\ UNCHANGED <<inputs,record,audits>>

Refuse ==
  /\ stage = "start" /\ role \notin {"owner","queue"}
  /\ stage' = "done"
  /\ UNCHANGED <<inputs,review,record,audits>>

Compare ==
  /\ stage = "start" /\ role = "owner"
  /\ outcome' = IF history # "complete" THEN "not_available"
                 ELSE IF supplied = balance THEN "agreed" ELSE "mismatch"
  /\ difference' = IF history = "complete" THEN supplied - balance ELSE "absent"
  /\ marks' = IF outcome' = "agreed" THEN covered ELSE {}
  /\ writes' = writes + 1 /\ stage' = "committed"
  /\ UNCHANGED <<inputs,review,audits>>

Audit ==
  /\ stage = "committed" /\ audits' = audits + 1 /\ stage' = "retry"
  /\ UNCHANGED <<inputs,review,record>>

Retry ==
  /\ stage = "retry" /\ stage' = "done"
  /\ UNCHANGED <<inputs,review,record,audits>>

Next == Project \/ Refuse \/ Compare \/ Audit \/ Retry \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Projection ==
  (stage = "done" /\ role = "queue") =>
    /\ total = Cardinality(cards)
    /\ figures = total - Cardinality(cards \cap {"receipt","recurring"})
    /\ visible = page
    /\ (oldest = 0) = (cards = {})
    /\ \A k \in cards : oldest >= ages[k]
    /\ cards # {} => \E k \in cards : oldest = ages[k]

Isolation == role # "owner" => record = <<"none","absent",{},0>> /\ audits = 0
Coverage == (role = "owner" /\ stage # "start") =>
  IF history = "complete"
  THEN /\ difference = supplied - (IF debt THEN 7 ELSE 3)
       /\ outcome = (IF difference = 0 THEN "agreed" ELSE "mismatch")
  ELSE /\ outcome = "not_available" /\ difference = "absent"
Agreement == marks = (IF outcome = "agreed" THEN {"purchase"} ELSE {})
Once ==
  /\ writes = (IF role = "owner" /\ stage # "start" THEN 1 ELSE 0)
  /\ audits = (IF stage \in {"retry","done"} THEN writes ELSE 0)
Completion == <>(stage = "done")
====
