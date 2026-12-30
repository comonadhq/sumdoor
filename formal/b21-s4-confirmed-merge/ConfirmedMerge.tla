---- MODULE ConfirmedMerge ----
EXTENDS Naturals

VARIABLES owner, choice, edit, complete, stage, preview, status, hidden,
          receipt, field, merges, restores, refreshes

inputs == <<owner, choice, edit, complete>>
ledger == <<status, hidden, receipt, field, merges, restores, refreshes>>
vars == <<inputs, stage, preview, ledger>>
Winner == IF choice = "both" THEN "survivor" ELSE "loser"

Init ==
  /\ owner \in BOOLEAN
  /\ choice \in {"both", "loser"}
  /\ edit \in {"none", "before", "after"}
  /\ complete \in BOOLEAN
  /\ stage = 0
  /\ preview = "none"
  /\ status = "open"
  /\ hidden = FALSE
  /\ receipt = "loser"
  /\ field = "original"
  /\ merges = 0
  /\ restores = 0
  /\ refreshes = 0

Preview ==
  /\ stage = 0
  /\ stage' = 1
  /\ preview' = IF owner THEN Winner ELSE "none"
  /\ UNCHANGED <<inputs, ledger>>

Confirm ==
  /\ stage = 1
  /\ stage' = 2
  /\ IF owner /\ edit # "before" /\ complete
     THEN /\ status' = "merged"
          /\ hidden' = TRUE
          /\ receipt' = IF complete THEN "survivor" ELSE "loser"
          /\ field' = preview
          /\ merges' = 1
          /\ restores' = 0
          /\ refreshes' = 1
     ELSE UNCHANGED ledger
  /\ UNCHANGED <<inputs, preview>>

Undo ==
  /\ stage \in {2, 3}
  /\ stage' = stage + 1
  /\ IF status = "merged" /\ edit # "after" /\ restores = 0
     THEN /\ status' = "open"
          /\ hidden' = FALSE
          /\ receipt' = "loser"
          /\ field' = "original"
          /\ UNCHANGED merges
          /\ restores' = restores + 1
          /\ refreshes' = refreshes + 1
     ELSE UNCHANGED ledger
  /\ UNCHANGED <<inputs, preview>>

Next == Preview \/ Confirm \/ Undo \/ (stage = 4 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

ReadOnly == stage <= 1 => merges = 0 /\ restores = 0 /\ ~hidden /\ field = "original"
Isolation == ~owner => preview = "none" /\ merges = 0
OriginalReceipt ==
  /\ hidden = (status = "merged")
  /\ receipt = IF hidden THEN "survivor" ELSE "loser"
  /\ (~complete => merges = 0)
FreshEffects ==
  /\ (edit = "before" => merges = 0)
  /\ (edit = "after" => restores = 0)
  /\ field = IF hidden THEN Winner ELSE "original"
  /\ (stage >= 2 /\ owner /\ edit # "before" /\ complete => merges = 1)
SingleInverse ==
  /\ restores <= merges /\ merges <= 1
  /\ refreshes = merges + restores
  /\ (stage >= 3 /\ edit = "none" => restores = merges)
Completion == <>(stage = 4)
====
