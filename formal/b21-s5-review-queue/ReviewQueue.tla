---- MODULE ReviewQueue ----
EXTENDS Naturals

VARIABLES actor, decision, retry, inverse, source, stage, token, status, audits,
          hidden, total, shown, ready, undone

inputs == <<actor, decision, retry, inverse, source>>
page == <<total, shown, ready>>
ledger == <<status, audits, hidden, undone>>
vars == <<inputs, stage, token, ledger, page>>
CanWrite == actor = "owner"
Visible == actor # "foreign"
Fresh == retry = "same"

Init ==
  /\ actor \in {"owner", "reader", "foreign"}
  /\ decision \in {"merge", "dismiss"}
  /\ retry \in {"same", "changedInput", "changedPrincipal", "changedEffect"}
  /\ inverse \in {"valid", "missingScope", "stale"}
  /\ source \in {"ready", "failed"}
  /\ stage = 0
  /\ token = FALSE
  /\ status = "open"
  /\ audits = 0
  /\ hidden = FALSE
  /\ undone = FALSE
  /\ total = 0 /\ shown = 0 /\ ready = FALSE

Read ==
  /\ stage = 0 /\ stage' = 1
  /\ ready' = (source = "ready")
  /\ total' = IF ready' /\ Visible THEN 2 ELSE 0
  /\ shown' = IF total' > 0 THEN 1 ELSE 0
  /\ UNCHANGED <<inputs, token, ledger>>

Preview ==
  /\ stage = 1 /\ stage' = 2
  /\ token' = (CanWrite /\ decision = "merge")
  /\ UNCHANGED <<inputs, page, ledger>>

Confirm ==
  /\ stage = 2 /\ decision = "merge" /\ stage' = 3
  /\ IF token /\ Fresh
     THEN /\ status' = "merged" /\ audits' = 1 /\ hidden' = TRUE
     ELSE UNCHANGED <<status, audits, hidden>>
  /\ UNCHANGED <<inputs, page, token, undone>>

Dismiss ==
  /\ stage = 2 /\ decision = "dismiss" /\ stage' = 3
  /\ IF CanWrite
     THEN /\ status' = "dismissed" /\ audits' = 1
     ELSE UNCHANGED <<status, audits>>
  /\ UNCHANGED <<inputs, page, token, hidden, undone>>

Undo ==
  /\ stage \in {3,4} /\ stage' = stage + 1
  /\ IF status = "merged" /\ inverse = "valid"
     THEN /\ status' = "open" /\ audits' = audits + 1
          /\ hidden' = FALSE /\ undone' = TRUE
     ELSE UNCHANGED ledger
  /\ UNCHANGED <<inputs, page, token>>

Next == Read \/ Preview \/ Confirm \/ Dismiss \/ Undo \/ (stage = 5 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

CountBeforePage ==
  /\ (stage > 0 => ready = (source = "ready"))
  /\ (ready /\ Visible => total = 2 /\ shown = 1)
  /\ (~ready \/ ~Visible => total = 0 /\ shown = 0)
ReadOnly == stage <= 2 => status = "open" /\ audits = 0 /\ ~hidden
Isolation == ~CanWrite => ~token /\ status = "open" /\ audits = 0
BoundPreview == (decision = "merge" /\ audits > 0) => token /\ Fresh
OneDecision ==
  /\ hidden = (status = "merged")
  /\ (CanWrite /\ stage >= 3 /\ decision = "dismiss" => status = "dismissed" /\ audits = 1)
  /\ (CanWrite /\ stage = 3 /\ decision = "merge" /\ Fresh => hidden /\ audits = 1)
SingleUndo ==
  /\ audits <= 2
  /\ (undone => status = "open" /\ audits = 2 /\ inverse = "valid")
  /\ (stage >= 4 /\ token /\ Fresh /\ inverse = "valid" => undone)
Completion == <>(stage = 5)
====
