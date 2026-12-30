---- MODULE Replay ----
EXTENDS Integers, FiniteSets, Sequences

VARIABLES stage, role, history, debt, opening, delta, hidden, receipt, split,
          dismissal, rejection, proposed, removed, marks, records, audits, other

old == {"csv", "pending"}
allRows == old \cup {"posted", "earlier", "later", "mirror", "plain"}
inputs == <<role, history, debt, opening, delta>>
links == <<receipt, split, dismissal, rejection>>
ledger == <<hidden, links, proposed, removed>>
checks == <<marks, records, audits>>
vars == <<stage, inputs, ledger, checks, other>>
live == allRows \ (hidden \cup removed)
move(id, loser) == IF id = loser THEN "posted" ELSE id
balance == opening + (IF debt THEN 2 ELSE -2)
supplied == (IF debt THEN opening + 2 ELSE opening - 2) + delta
foreign == {"row", "statement", "dismissal", "rejection"}

Init ==
  /\ stage = "move"
  /\ role \in {"owner", "foreign", "job"}
  /\ history \in {"full", "shallow", "absent", "held"}
  /\ debt \in BOOLEAN /\ opening \in {-3, 1, 3} /\ delta \in {-1, 0, 1}
  /\ hidden = {} /\ removed = {} /\ proposed = {}
  /\ receipt = "pending" /\ split = "csv"
  /\ dismissal = "csv" /\ rejection = "pending"
  /\ marks = [r \in allRows |-> IF r = "earlier" THEN 1 ELSE 0]
  /\ records = <<>> /\ audits = 0 /\ other = foreign

Move ==
  /\ stage = "move"
  /\ \E loser \in old \ hidden :
       /\ hidden' = hidden \cup {loser}
       /\ receipt' = move(receipt, loser) /\ split' = move(split, loser)
       /\ dismissal' = move(dismissal, loser) /\ rejection' = move(rejection, loser)
  /\ stage' = IF hidden' = old THEN "replay" ELSE "move"
  /\ UNCHANGED <<inputs, proposed, removed, checks, other>>

Detect ==
  /\ stage = "replay"
  /\ proposed' = {p \in {"duplicate", "transfer"} :
        (IF p = "duplicate" THEN dismissal ELSE rejection) # "posted"}
  /\ stage' = "undo"
  /\ UNCHANGED <<inputs, hidden, links, removed, checks, other>>

Undo ==
  /\ stage = "undo"
  /\ removed' = ({"csv", "posted", "plain"} \cap live) \ {split, receipt}
  /\ stage' = "restore"
  /\ UNCHANGED <<inputs, hidden, links, proposed, checks, other>>

Restore ==
  /\ stage = "restore"
  /\ removed' = removed \ ({"plain", "csv"} \ hidden)
  /\ stage' = "compare"
  /\ UNCHANGED <<inputs, hidden, links, proposed, checks, other>>

Refuse ==
  /\ stage = "compare" /\ role # "owner" /\ stage' = "done"
  /\ UNCHANGED <<inputs, ledger, checks, other>>

result == IF history # "full" THEN <<"not_available", "absent">>
          ELSE IF supplied = balance THEN <<"agreed", 0>>
          ELSE <<"mismatch", supplied - balance>>
covered == live \ {"later", "mirror", "plain"}

Compare ==
  /\ stage \in {"compare", "fresh"} /\ role = "owner"
  /\ records' = Append(records, result)
  /\ marks' = [r \in allRows |->
        IF result[1] = "agreed" /\ r \in covered /\ marks[r] = 0
        THEN 2 + Len(records) ELSE marks[r]]
  /\ stage' = "audit"
  /\ UNCHANGED <<inputs, ledger, audits, other>>

Audit ==
  /\ stage = "audit" /\ audits' = audits + 1
  /\ stage' = IF audits' = 1 THEN "retry" ELSE "done"
  /\ UNCHANGED <<inputs, ledger, marks, records, other>>

Retry ==
  /\ stage = "retry" /\ stage' = "fresh"
  /\ UNCHANGED <<inputs, ledger, checks, other>>

Next == Move \/ Detect \/ Undo \/ Restore \/ Refuse \/ Compare \/ Audit \/ Retry
        \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Canonical ==
  /\ "posted" \in live
  /\ receipt = (IF "pending" \in hidden THEN "posted" ELSE "pending")
  /\ split = (IF "csv" \in hidden THEN "posted" ELSE "csv")
  /\ stage # "move" => hidden = old
Memory == dismissal = split /\ rejection = receipt /\ proposed = {}
ImportScope == removed = (IF stage = "restore" THEN {"plain"} ELSE {})
Agreement ==
  /\ \A i \in 1..Len(records) :
       records[i] = (IF history # "full" THEN <<"not_available", "absent">>
                    ELSE <<IF delta = 0 THEN "agreed" ELSE "mismatch", delta>>)
  /\ \A r \in allRows : marks[r] =
       (IF r = "earlier" THEN 1
        ELSE IF r = "posted" /\ Len(records) > 0 /\ history = "full" /\ delta = 0 THEN 2 ELSE 0)
Isolation == other = foreign /\ (role # "owner" => records = <<>> /\ audits = 0)
Once ==
  /\ Len(records) = audits + (IF stage = "audit" THEN 1 ELSE 0)
  /\ stage \in {"retry","fresh"} => audits = 1
  /\ stage = "done" /\ role = "owner" => audits = 2
Completion == <>(stage = "done")
====
