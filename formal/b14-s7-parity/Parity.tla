----------------------------- MODULE Parity -----------------------------
EXTENDS Naturals

Doors == {"trpc", "rest", "mcp", "cli"}
Legs == {"debit", "credit"}
Costs == {"unavailable", "zero", "positive"}
Access == {"writer", "reader", "foreign"}
Tokens == {"absent", "current", "expired", "mismatch", "spent"}

VARIABLES access, visible, cost, shown, estimates, token, deletion, revision,
          history, deletes, restores, receipt, approved, restoredRevision

facts == <<access, visible, cost>>
pages == <<shown, estimates>>
rule == <<token, deletion, revision, history, deletes, restores, receipt,
          approved, restoredRevision>>
vars == <<facts, pages, rule>>

Init ==
  /\ access \in Access /\ visible \in BOOLEAN /\ cost \in Costs
  /\ shown = [d \in Doors |-> {}]
  /\ estimates = [d \in Doors |-> "none"]
  /\ token = "absent" /\ deletion = 0 /\ revision = 0
  /\ history = {"applied", "skipped"}
  /\ deletes = 0 /\ restores = 0 /\ receipt = FALSE
  /\ approved = FALSE /\ restoredRevision = 0

List ==
  /\ \E d \in Doors:
       LET allowed == access # "foreign" /\ visible IN
         /\ shown' = [shown EXCEPT ![d] = IF allowed THEN Legs ELSE {}]
         /\ estimates' = [estimates EXCEPT ![d] = IF allowed THEN cost ELSE "none"]
  /\ UNCHANGED <<facts, rule>>

Challenge ==
  /\ access = "writer" /\ deletion = 0 /\ deletes = 0
  /\ token' \in {"current", "expired", "mismatch"}
  /\ UNCHANGED <<facts, pages, deletion, revision, history, deletes, restores,
                  receipt, approved, restoredRevision>>

Delete ==
  /\ access = "writer" /\ token = "current" /\ deletion = 0
  /\ deletion' = 1 /\ revision' = 1 /\ deletes' = deletes + 1
  /\ approved' = (token = "current") /\ token' = "spent"
  /\ UNCHANGED <<facts, pages, history, restores, receipt, restoredRevision>>

Change ==
  /\ deletion = 1 /\ revision = 1
  /\ revision' = 2
  /\ UNCHANGED <<facts, pages, token, deletion, history, deletes, restores,
                  receipt, approved, restoredRevision>>

Restore ==
  /\ access = "writer" /\ deletion = 1 /\ ~receipt
  /\ revision = deletion
  /\ deletion' = 0 /\ restoredRevision' = revision
  /\ restores' = restores + 1 /\ receipt' = TRUE
  /\ UNCHANGED <<facts, pages, token, revision, history, deletes, approved>>

Next == List \/ Challenge \/ Delete \/ Change \/ Restore
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ access \in Access /\ visible \in BOOLEAN /\ cost \in Costs
  /\ shown \in [Doors -> SUBSET Legs]
  /\ estimates \in [Doors -> Costs \cup {"none"}]
  /\ token \in Tokens /\ deletion \in 0..1 /\ revision \in 0..2
  /\ deletes \in 0..1 /\ restores \in 0..1 /\ receipt \in BOOLEAN
  /\ approved \in BOOLEAN /\ restoredRevision \in 0..2
PairVisibility ==
  \A d \in Doors:
    /\ shown[d] \in {{}, Legs}
    /\ shown[d] # {} => (visible /\ access # "foreign")
    /\ estimates[d] = (IF shown[d] = {} THEN "none" ELSE cost)
ConfirmOnce ==
  /\ deletes = 1 => (approved /\ token = "spent")
  /\ deletes = deletion + restores
  /\ history = {"applied", "skipped"}
SameDeletion ==
  /\ receipt = (restores = 1)
  /\ receipt => (restoredRevision = 1 /\ deletion = 0)
SpaceBound == access # "writer" => (deletes = 0 /\ restores = 0 /\ ~receipt)
=========================================================================
