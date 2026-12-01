---- MODULE QueriesPart2 ----
EXTENDS Integers, FiniteSets

Spaces == {"s1", "s2"}
Actors == {"user", "system"}

FxCols == {"base_amount_minor", "base_currency", "fx_rate", "fx_rate_date"}
AllCols == {"category_id", "flow_type", "notes", "amount_minor", "raw_description"} \cup FxCols

\* Three Transactions: r1 in s1 with locked fields, r2 in s1 unlocked, r3 in s2.
RowIds == {1, 2, 3}
RowSpace(r) == IF r = 3 THEN "s2" ELSE "s1"
RowVisible(r) == TRUE
RowLocked(r) ==
  IF r = 1 THEN {"category_id", "flow_type", "base_amount_minor", "raw_description"}
  ELSE {}

ParentAmount == 100
SplitSums == {90, 100}

PatchSets == {
  {"category_id", "notes"},
  FxCols,
  {"amount_minor", "notes"},
  {"raw_description"},
  {"amount_minor", "raw_description"}
}

VARIABLES
  lastKind,
  lastCallerSpace,
  lastTarget,
  lastActor,
  lastModifiedSpace,
  lastWrittenCols,
  lastSkippedCols,
  lastFingerprintStored,
  lastSplitsSum,
  lastSplitsCurrencyOk

vars == <<
  lastKind,
  lastCallerSpace,
  lastTarget,
  lastActor,
  lastModifiedSpace,
  lastWrittenCols,
  lastSkippedCols,
  lastFingerprintStored,
  lastSplitsSum,
  lastSplitsCurrencyOk
>>

Init ==
  /\ lastKind = "init"
  /\ lastCallerSpace = "s1"
  /\ lastTarget = 1
  /\ lastActor = "system"
  /\ lastModifiedSpace = "none"
  /\ lastWrittenCols = {}
  /\ lastSkippedCols = {}
  /\ lastFingerprintStored = TRUE
  /\ lastSplitsSum = ParentAmount
  /\ lastSplitsCurrencyOk = TRUE

UpdateTransaction(space, rowId, actor, patchCols, hasFingerprint) ==
  /\ space \in Spaces
  /\ rowId \in RowIds
  /\ actor \in Actors
  /\ patchCols \in PatchSets
  /\ hasFingerprint \in BOOLEAN
  /\ LET needsFp == ("amount_minor" \in patchCols) \/ ("raw_description" \in patchCols)
     IN /\ (~needsFp \/ hasFingerprint)
        /\ IF RowSpace(rowId) = space /\ RowVisible(rowId)
           THEN LET locked == RowLocked(rowId)
                    fxLocked == (locked \cap FxCols) # {}
                    effectiveLocked == IF fxLocked THEN locked \cup FxCols ELSE locked
                    skipped == IF actor = "system" THEN patchCols \cap effectiveLocked ELSE {}
                    written == patchCols \ skipped
                    patchesBothFp == ("amount_minor" \in patchCols) /\ ("raw_description" \in patchCols)
                    writesAmount == "amount_minor" \in written
                    writesDesc == "raw_description" \in written
                    writesFpInput == writesAmount \/ writesDesc
                    partialFpLock == patchesBothFp /\ writesFpInput /\ ~(writesAmount /\ writesDesc)
                IN /\ ~partialFpLock
                   /\ lastKind' = "txn_update"
                   /\ lastCallerSpace' = space
                   /\ lastTarget' = rowId
                   /\ lastActor' = actor
                   /\ lastModifiedSpace' = IF written # {} THEN RowSpace(rowId) ELSE "none"
                   /\ lastWrittenCols' = written
                   /\ lastSkippedCols' = skipped
                   /\ lastFingerprintStored' = IF writesFpInput THEN hasFingerprint ELSE TRUE
                   /\ lastSplitsSum' = ParentAmount
                   /\ lastSplitsCurrencyOk' = TRUE
           ELSE /\ lastKind' = "txn_update"
                /\ lastCallerSpace' = space
                /\ lastTarget' = rowId
                /\ lastActor' = actor
                /\ lastModifiedSpace' = "none"
                /\ lastWrittenCols' = {}
                /\ lastSkippedCols' = {}
                /\ lastFingerprintStored' = TRUE
                /\ lastSplitsSum' = ParentAmount
                /\ lastSplitsCurrencyOk' = TRUE

ReplaceSplits(space, rowId, splitSum, matchesCurrency) ==
  /\ space \in Spaces
  /\ rowId \in RowIds
  /\ splitSum \in SplitSums
  /\ matchesCurrency \in BOOLEAN
  /\ IF RowSpace(rowId) = space /\ RowVisible(rowId) /\ splitSum = ParentAmount /\ matchesCurrency
     THEN /\ lastKind' = "splits"
          /\ lastCallerSpace' = space
          /\ lastTarget' = rowId
          /\ lastActor' = "user"
          /\ lastModifiedSpace' = RowSpace(rowId)
          /\ lastWrittenCols' = {}
          /\ lastSkippedCols' = {}
          /\ lastFingerprintStored' = TRUE
          /\ lastSplitsSum' = splitSum
          /\ lastSplitsCurrencyOk' = matchesCurrency
     ELSE /\ lastKind' = "splits"
          /\ lastCallerSpace' = space
          /\ lastTarget' = rowId
          /\ lastActor' = "user"
          /\ lastModifiedSpace' = "none"
          /\ lastWrittenCols' = {}
          /\ lastSkippedCols' = {}
          /\ lastFingerprintStored' = TRUE
          /\ lastSplitsSum' = ParentAmount
          /\ lastSplitsCurrencyOk' = TRUE

MutateEntity(space, ownerSpace) ==
  /\ space \in Spaces
  /\ ownerSpace \in Spaces
  /\ lastKind' = "entity"
  /\ lastCallerSpace' = space
  /\ lastTarget' = 1
  /\ lastActor' = "user"
  /\ lastModifiedSpace' = IF ownerSpace = space THEN ownerSpace ELSE "none"
  /\ lastWrittenCols' = {}
  /\ lastSkippedCols' = {}
  /\ lastFingerprintStored' = TRUE
  /\ lastSplitsSum' = ParentAmount
  /\ lastSplitsCurrencyOk' = TRUE

Next ==
  \/ \E s \in Spaces, r \in RowIds, a \in Actors, p \in PatchSets, fp \in BOOLEAN :
       UpdateTransaction(s, r, a, p, fp)
  \/ \E s \in Spaces, r \in RowIds, sm \in SplitSums, mc \in BOOLEAN :
       ReplaceSplits(s, r, sm, mc)
  \/ \E s \in Spaces, os \in Spaces : MutateEntity(s, os)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ lastKind \in {"init", "txn_update", "splits", "entity"}
  /\ lastCallerSpace \in Spaces
  /\ lastTarget \in RowIds
  /\ lastActor \in Actors
  /\ lastModifiedSpace \in (Spaces \cup {"none"})
  /\ lastWrittenCols \subseteq AllCols
  /\ lastSkippedCols \subseteq AllCols
  /\ lastFingerprintStored \in BOOLEAN
  /\ lastSplitsSum \in SplitSums
  /\ lastSplitsCurrencyOk \in BOOLEAN

SpaceIsolationSound ==
  lastModifiedSpace = "none" \/ lastModifiedSpace = lastCallerSpace

LockedFieldsSurvive ==
  (lastKind = "txn_update" /\ lastActor = "system") =>
    (lastWrittenCols \cap RowLocked(lastTarget)) = {}

FxSnapshotAtomicLock ==
  (lastKind = "txn_update" /\ lastActor = "system" /\ "base_amount_minor" \in RowLocked(lastTarget)) =>
    (lastWrittenCols \cap FxCols) = {}

FingerprintCoupled ==
  (lastKind = "txn_update" /\ (("amount_minor" \in lastWrittenCols) \/ ("raw_description" \in lastWrittenCols))) =>
    lastFingerprintStored = TRUE

SplitsSumExact ==
  (lastKind = "splits" /\ lastModifiedSpace # "none") =>
    (lastSplitsSum = ParentAmount /\ lastSplitsCurrencyOk = TRUE)

====
