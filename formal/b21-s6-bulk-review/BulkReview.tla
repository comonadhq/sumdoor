---- MODULE BulkReview ----
EXTENDS Naturals

VARIABLES actor, action, defect, retry, inverse, source, third,
          stage, token, status, audits, undone, reconciled

inputs == <<actor, action, defect, retry, inverse, source, third>>
ledger == <<status, audits, undone>>
vars == <<inputs, stage, token, ledger, reconciled>>
selected == {1, 2}
all == {1, 2, 3}
initial == <<"open", IF defect = "closed" THEN "dismissed" ELSE "open", third>>
canWrite == actor = "owner" /\ (defect = "none" \/ (action = "dismiss" /\ defect = "linked"))
fresh == retry = "same"
openSet == \A i \in selected : status[i] = "open"

Init ==
  /\ actor \in {"owner", "reader"}
  /\ action \in {"merge", "dismiss"}
  /\ defect \in {"none", "repeated", "overlap", "stale", "foreign", "closed", "linked"}
  /\ retry \in {"same", "principal", "selection", "survivor", "effect", "cancel"}
  /\ inverse \in {"valid", "stale"}
  /\ source \in {"complete", "partial", "unavailable"}
  /\ third \in {"open", "absent"}
  /\ stage = 0 /\ token = FALSE /\ reconciled = FALSE
  /\ status = initial /\ audits = <<0, 0, 0>> /\ undone = FALSE

Preview ==
  /\ stage = 0 /\ stage' = 1
  /\ token' = (canWrite /\ openSet /\ action = "merge")
  /\ UNCHANGED <<inputs, ledger, reconciled>>

Apply(value) ==
  /\ status' = [i \in all |-> IF i \in selected THEN value ELSE status[i]]
  /\ audits' = [i \in all |-> IF i \in selected THEN audits[i] + 1 ELSE audits[i]]
  /\ UNCHANGED undone

Confirm ==
  /\ stage \in {1, 2} /\ action = "merge"
  /\ stage' = stage + 1
  /\ IF token /\ fresh /\ openSet THEN Apply("merged") ELSE UNCHANGED ledger
  /\ UNCHANGED <<inputs, token, reconciled>>

Dismiss ==
  /\ stage \in {1, 2} /\ action = "dismiss"
  /\ stage' = stage + 1
  /\ IF canWrite /\ openSet /\ retry # "cancel" THEN Apply("dismissed") ELSE UNCHANGED ledger
  /\ UNCHANGED <<inputs, token, reconciled>>

Undo ==
  /\ stage \in {3, 4} /\ stage' = stage + 1
  /\ IF status[1] = "merged" /\ inverse = "valid"
     THEN /\ status' = [status EXCEPT ![1] = "open"]
          /\ undone' = TRUE
          /\ audits' = [audits EXCEPT ![1] = @ + 1]
     ELSE UNCHANGED ledger
  /\ UNCHANGED <<inputs, token, reconciled>>

Read ==
  /\ stage = 5 /\ stage' = 6
  /\ reconciled' = (source = "complete" /\ (\A i \in all : status[i] # "open"))
  /\ UNCHANGED <<inputs, token, ledger>>

Next == Preview \/ Confirm \/ Dismiss \/ Undo \/ Read \/ (stage = 6 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Isolation == ~canWrite => ~token /\ status = initial /\ audits = <<0, 0, 0>>
BoundPreview == action = "merge" /\ audits[2] > 0 => token /\ fresh
Untouched == status[3] = third /\ audits[3] = 0
Atomic ==
  /\ (stage <= 1 \/ retry = "cancel" => status = initial /\ audits = <<0, 0, 0>>)
  /\ (stage \in {2, 3} => audits[1] = audits[2])
  /\ (stage >= 2 /\ canWrite /\ action = "merge" /\ fresh => status[2] = "merged")
  /\ (stage >= 2 /\ canWrite /\ action = "dismiss" /\ retry # "cancel" => status[2] = "dismissed")
  /\ (audits[2] = 1 /\ ~undone => status[1] = status[2] /\ status[1] # "open")
Once ==
  /\ audits[2] <= 1
  /\ audits[1] = audits[2] + (IF undone THEN 1 ELSE 0)
  /\ (undone => inverse = "valid" /\ status[1] = "open" /\ status[2] = "merged")
  /\ (stage >= 4 /\ status[2] = "merged" /\ inverse = "valid" => undone)
CompleteEmpty == reconciled = (stage = 6 /\ source = "complete" /\ third = "absent"
                              /\ status[1] # "open" /\ status[2] # "open")
Completion == <>(stage = 6)
====
