---- MODULE DetailsActivities ----
EXTENDS Integers, FiniteSets

Spaces == {"s1", "s2"}
Txns == {"t1", "t2"}
TxnSpace == [t1 |-> "s1", t2 |-> "s2"]
TxnCur == [t1 |-> "GBP", t2 |-> "USD"]
Currencies == {"GBP", "USD"}
Amounts == {-10, -6, -4, 0}
Batches == {"b1", "b2"}
BatchSpace == [b1 |-> "s1", b2 |-> "s2"]
ActSlots == {"a1", "a2"}
DedupKeys == {"k1"}
CorrIds == {"c1", "c2"}
ActorKinds == {"user", "system"}

VARIABLES
  aliveSpaces,
  txnAmt,
  splits,
  batches,
  activities,
  auditHistory

vars == <<aliveSpaces, txnAmt, splits, batches, activities, auditHistory>>

NoActivity == [present |-> FALSE]

Init ==
  /\ aliveSpaces = Spaces
  /\ txnAmt = [t1 |-> -10, t2 |-> -10]
  /\ splits = [t \in Txns |-> <<>>]
  /\ batches = [b \in Batches |-> FALSE]
  /\ activities = [slot \in ActSlots |-> NoActivity]
  /\ auditHistory = {}

Len(seq) ==
  IF seq = <<>> THEN 0
  ELSE IF DOMAIN seq = {1} THEN 1
  ELSE 2

SumTwo(seq) ==
  IF seq = <<>> THEN 0
  ELSE IF Len(seq) = 1 THEN seq[1].amt
  ELSE seq[1].amt + seq[2].amt

CommitSplits(t, a1, a2, cur) ==
  /\ TxnSpace[t] \in aliveSpaces
  /\ cur \in Currencies
  /\ cur = TxnCur[t]
  /\ a1 \in {-10, -6, -4}
  /\ a2 \in {-4, 0}
  /\ LET candidate == IF a2 = 0 THEN <<[amt |-> a1, cur |-> cur]>> ELSE <<[amt |-> a1, cur |-> cur], [amt |-> a2, cur |-> cur]>>
         total == IF a2 = 0 THEN a1 ELSE a1 + a2
     IN /\ total = txnAmt[t]
        /\ splits' = [splits EXCEPT ![t] = candidate]
  /\ UNCHANGED <<aliveSpaces, txnAmt, batches, activities, auditHistory>>

ClearSplits(t) ==
  /\ TxnSpace[t] \in aliveSpaces
  /\ splits[t] # <<>>
  /\ splits' = [splits EXCEPT ![t] = <<>>]
  /\ UNCHANGED <<aliveSpaces, txnAmt, batches, activities, auditHistory>>

UpdateTxnAmount(t, nextAmt) ==
  /\ TxnSpace[t] \in aliveSpaces
  /\ nextAmt \in {-10, -6}
  /\ (splits[t] = <<>> \/ SumTwo(splits[t]) = nextAmt)
  /\ txnAmt' = [txnAmt EXCEPT ![t] = nextAmt]
  /\ UNCHANGED <<aliveSpaces, splits, batches, activities, auditHistory>>

CreateBatch(b) ==
  /\ BatchSpace[b] \in aliveSpaces
  /\ batches[b] = FALSE
  /\ batches' = [batches EXCEPT ![b] = TRUE]
  /\ UNCHANGED <<aliveSpaces, txnAmt, splits, activities, auditHistory>>

EmitNotify(slot, s, ak, dk, cid) ==
  /\ s \in aliveSpaces
  /\ ~activities[slot].present
  /\ ak \in ActorKinds
  /\ dk \in DedupKeys
  /\ cid \in CorrIds
  /\ \A other \in ActSlots :
       ~(activities[other].present
         /\ activities[other].band = "notify"
         /\ activities[other].space = s
         /\ activities[other].dedupKey = dk)
  /\ LET aid == IF ak = "user" THEN s ELSE "none"
         row == [
           present |-> TRUE,
           space |-> s,
           band |-> "notify",
           priority |-> 2,
           actorKind |-> ak,
           actorId |-> aid,
           status |-> "unread",
           userId |-> s,
           dedupKey |-> dk,
           corrId |-> cid
         ]
     IN activities' = [activities EXCEPT ![slot] = row]
  /\ UNCHANGED <<aliveSpaces, txnAmt, splits, batches, auditHistory>>

EmitAudit(slot, s, ak, dk, cid) ==
  /\ s \in aliveSpaces
  /\ ~activities[slot].present
  /\ ak \in ActorKinds
  /\ dk \in DedupKeys
  /\ cid \in CorrIds
  /\ \A other \in ActSlots :
       ~(activities[other].present
         /\ activities[other].band = "audit"
         /\ activities[other].space = s
         /\ activities[other].dedupKey = dk
         /\ activities[other].corrId = cid)
  /\ LET aid == IF ak = "user" THEN s ELSE "none"
         row == [
           present |-> TRUE,
           space |-> s,
           band |-> "audit",
           priority |-> 4,
           actorKind |-> ak,
           actorId |-> aid,
           status |-> "none",
           userId |-> "none",
           dedupKey |-> dk,
           corrId |-> cid
         ]
     IN /\ activities' = [activities EXCEPT ![slot] = row]
        /\ auditHistory' = auditHistory \cup {[slot |-> slot, row |-> row]}
  /\ UNCHANGED <<aliveSpaces, txnAmt, splits, batches>>

MarkNotifyRead(slot) ==
  /\ activities[slot].present
  /\ activities[slot].band = "notify"
  /\ activities[slot].status = "unread"
  /\ activities' = [activities EXCEPT ![slot].status = "read"]
  /\ UNCHANGED <<aliveSpaces, txnAmt, splits, batches, auditHistory>>

EraseSpace(s) ==
  /\ s \in aliveSpaces
  /\ aliveSpaces' = aliveSpaces \ {s}
  /\ splits' = [t \in Txns |-> IF TxnSpace[t] = s THEN <<>> ELSE splits[t]]
  /\ batches' = [b \in Batches |-> IF BatchSpace[b] = s THEN FALSE ELSE batches[b]]
  /\ activities' = [slot \in ActSlots |->
       IF activities[slot].present /\ activities[slot].space = s
       THEN NoActivity
       ELSE activities[slot]]
  /\ UNCHANGED <<txnAmt, auditHistory>>

Idle ==
  /\ aliveSpaces = {}
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Txns, a1 \in {-10, -6, -4}, a2 \in {-4, 0}, c \in Currencies : CommitSplits(t, a1, a2, c)
  \/ \E t \in Txns : ClearSplits(t)
  \/ \E t \in Txns, a \in {-10, -6} : UpdateTxnAmount(t, a)
  \/ \E b \in Batches : CreateBatch(b)
  \/ \E slot \in ActSlots, s \in Spaces, ak \in ActorKinds, dk \in DedupKeys, cid \in CorrIds :
       EmitNotify(slot, s, ak, dk, cid)
  \/ \E slot \in ActSlots, s \in Spaces, ak \in ActorKinds, dk \in DedupKeys, cid \in CorrIds :
       EmitAudit(slot, s, ak, dk, cid)
  \/ \E slot \in ActSlots : MarkNotifyRead(slot)
  \/ \E s \in Spaces : EraseSpace(s)
  \/ Idle

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ aliveSpaces \subseteq Spaces
  /\ \A t \in Txns : txnAmt[t] \in {-10, -6}
  /\ \A b \in Batches : batches[b] \in BOOLEAN

SplitsSumAndCurrencySound ==
  \A t \in Txns :
    (TxnSpace[t] \in aliveSpaces /\ splits[t] # <<>>) =>
      /\ SumTwo(splits[t]) = txnAmt[t]
      /\ \A i \in DOMAIN splits[t] : splits[t][i].cur = TxnCur[t]

ActivityBandInvariants ==
  \A slot \in ActSlots :
    activities[slot].present =>
      /\ activities[slot].space \in aliveSpaces
      /\ ((activities[slot].band = "notify"
           /\ activities[slot].status \in {"unread", "read"}
           /\ activities[slot].userId = activities[slot].space
           /\ activities[slot].priority \in 1..3)
          \/ (activities[slot].band = "audit"
              /\ activities[slot].status = "none"
              /\ activities[slot].userId = "none"
              /\ activities[slot].priority \in 4..10))
      /\ ((activities[slot].actorKind = "user" /\ activities[slot].actorId = activities[slot].space)
          \/ (activities[slot].actorKind = "system" /\ activities[slot].actorId = "none"))

ActivityDedupSound ==
  \A s1, s2 \in ActSlots :
    (s1 # s2 /\ activities[s1].present /\ activities[s2].present
     /\ activities[s1].space = activities[s2].space
     /\ activities[s1].band = activities[s2].band
     /\ activities[s1].dedupKey = activities[s2].dedupKey) =>
      (activities[s1].band = "audit" /\ activities[s1].corrId # activities[s2].corrId)

AuditImmutableWhileSpaceAlive ==
  \A rec \in auditHistory :
    (rec.row.space \in aliveSpaces) => activities[rec.slot] = rec.row

ImportBatchesLiveUntilSpaceErased ==
  \A b \in Batches :
    batches[b] => BatchSpace[b] \in aliveSpaces

====
