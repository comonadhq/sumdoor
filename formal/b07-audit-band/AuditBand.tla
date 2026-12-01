---- MODULE AuditBand ----
EXTENDS Integers, FiniteSets

Actors == {"user", "system"}
LockableCols == {"notes", "flow_type", "display_name"}
AllCandidateCols == LockableCols \cup {"currency"}
UndoFacets == {"columns", "tags"}

CatalogEvents == {"account.created", "account.updated", "transaction.updated"}
VocabTypes == {"account_created", "account_updated", "transaction_updated"}
CandidateEvents == CatalogEvents \cup {"account.ghosted"}
CandidateTypes == VocabTypes \cup {"unlisted_activity"}

VARIABLES
  lockedFields,
  auditCommittedCount,
  auditRolledBackCount,
  lastJoinedRowCount,
  lastJoinedFacets,
  lastJoinedIrreversible,
  lastUndoBeforeLocked,
  lastPreCommandLocked,
  lastGateAdmitted,
  lastGateEvent,
  lastGateType

vars == <<
  lockedFields,
  auditCommittedCount,
  auditRolledBackCount,
  lastJoinedRowCount,
  lastJoinedFacets,
  lastJoinedIrreversible,
  lastUndoBeforeLocked,
  lastPreCommandLocked,
  lastGateAdmitted,
  lastGateEvent,
  lastGateType
>>

Init ==
  /\ lockedFields = {}
  /\ auditCommittedCount = 0
  /\ auditRolledBackCount = 0
  /\ lastJoinedRowCount = 0
  /\ lastJoinedFacets = {}
  /\ lastJoinedIrreversible = FALSE
  /\ lastUndoBeforeLocked = {}
  /\ lastPreCommandLocked = {}
  /\ lastGateAdmitted = TRUE
  /\ lastGateEvent = "account.created"
  /\ lastGateType = "account_created"

RunTransactionCommand(actor, col, withTag, irreversible, committed) ==
  /\ actor \in Actors
  /\ col \in AllCandidateCols
  /\ withTag \in BOOLEAN
  /\ irreversible \in BOOLEAN
  /\ committed \in BOOLEAN
  /\ col \in LockableCols
  /\ LET written == IF actor = "system" /\ col \in lockedFields THEN {} ELSE {col}
         nextLocked == IF actor = "user" THEN lockedFields \cup written ELSE lockedFields
         facets == IF irreversible
                     THEN {}
                     ELSE (IF written # {} THEN {"columns"} ELSE {}) \cup (IF withTag THEN {"tags"} ELSE {})
         emittedRows == IF committed /\ (written # {} \/ withTag \/ irreversible) THEN 1 ELSE 0
     IN /\ lockedFields' = IF committed THEN nextLocked ELSE lockedFields
        /\ auditCommittedCount' = IF committed /\ auditCommittedCount < 2 THEN auditCommittedCount + emittedRows ELSE auditCommittedCount
        /\ auditRolledBackCount' = IF ~committed THEN auditRolledBackCount ELSE auditRolledBackCount
        /\ lastJoinedRowCount' = emittedRows
        /\ lastJoinedFacets' = IF emittedRows = 1 THEN facets ELSE {}
        /\ lastJoinedIrreversible' = IF emittedRows = 1 THEN irreversible ELSE FALSE
        /\ lastPreCommandLocked' = lockedFields
        /\ lastUndoBeforeLocked' = IF emittedRows = 1 /\ ~irreversible THEN lockedFields ELSE {}
        /\ UNCHANGED <<lastGateAdmitted, lastGateEvent, lastGateType>>

CheckCatalogGate(ev, actType) ==
  /\ ev \in CandidateEvents
  /\ actType \in CandidateTypes
  /\ lastGateEvent' = ev
  /\ lastGateType' = actType
  /\ lastGateAdmitted' = (ev \in CatalogEvents /\ actType \in VocabTypes)
  /\ UNCHANGED <<
       lockedFields,
       auditCommittedCount,
       auditRolledBackCount,
       lastJoinedRowCount,
       lastJoinedFacets,
       lastJoinedIrreversible,
       lastUndoBeforeLocked,
       lastPreCommandLocked
     >>

Next ==
  \/ \E a \in Actors, c \in AllCandidateCols, wt \in BOOLEAN, irr \in BOOLEAN, ok \in BOOLEAN :
       RunTransactionCommand(a, c, wt, irr, ok)
  \/ \E ev \in CandidateEvents, at \in CandidateTypes :
       CheckCatalogGate(ev, at)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ lockedFields \subseteq AllCandidateCols
  /\ auditCommittedCount \in 0..2
  /\ auditRolledBackCount \in 0..2
  /\ lastJoinedRowCount \in 0..2
  /\ lastJoinedFacets \subseteq UndoFacets
  /\ lastJoinedIrreversible \in BOOLEAN
  /\ lastUndoBeforeLocked \subseteq LockableCols
  /\ lastPreCommandLocked \subseteq LockableCols
  /\ lastGateAdmitted \in BOOLEAN
  /\ lastGateEvent \in CandidateEvents
  /\ lastGateType \in CandidateTypes

AuditAfterCommitOnly ==
  auditRolledBackCount = 0

JoinedCommandSingleEvent ==
  /\ lastJoinedRowCount <= 1
  /\ (lastJoinedIrreversible => lastJoinedFacets = {})

LockedFieldsFromCatalog ==
  lockedFields \subseteq LockableCols

UndoMatchesPreState ==
  (lastJoinedRowCount = 1 /\ ~lastJoinedIrreversible) =>
    lastUndoBeforeLocked = lastPreCommandLocked

CatalogGateSound ==
  lastGateAdmitted => (lastGateEvent \in CatalogEvents /\ lastGateType \in VocabTypes)

====
