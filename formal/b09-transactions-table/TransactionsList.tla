---- MODULE TransactionsList ----
EXTENDS Integers, Sequences

Accounts == {"first", "second"}
Starts == {"none", "early", "late"}
Filters == {"none", "from_early", "from_late", "to_only"}
Amounts == {"known", "unknown"}
Rates == {"known", "missing"}
ReadStates == {"none", "empty", "partial", "ready"}
AmountStates == {"none", "ready", "needs_review"}
BaseStates == {"none", "ready", "needs_review", "missing_rate"}
Editable == {"category_id", "flow_type_override", "notes", "tags"}
Lockable == Editable \ {"tags"}
Surfaces == {"sheet", "none", "table", "partial_table", "partial_no_match", "no_data", "no_match"}

NoAnswer == [
  state |-> "none",
  hasCompleteFrom |-> FALSE,
  amountState |-> "none",
  baseState |-> "none"
]

VARIABLES
  starts,
  filter,
  hasRows,
  rowAmount,
  rowRate,
  answer,
  surface,
  edits,
  locks,
  activity,
  parts,
  flows,
  stale,
  override,
  manual,
  file,
  stored,
  holder,
  receipt,
  commits,
  drift,
  staleCommit,
  emitted,
  accountsRead,
  accountHit

listVars == <<starts, filter, hasRows, rowAmount, rowRate, answer, surface, edits, locks>>

detailVars == <<activity, parts, flows, stale, override, manual, file, stored>>
undoVars == <<holder, receipt, commits, drift, staleCommit, emitted>>
searchVars == <<accountsRead, accountHit>>
vars == <<listVars, detailVars, undoVars, searchVars>>

Drafts == {<<>>, <<-3>>, <<0, -3>>, <<-1, -1>>, <<-1, -2>>, <<1, -4>>}
Balanced(lines) ==
  \/ Len(lines) = 0
  \/ /\ Len(lines) = 2
     /\ lines[1] # 0 /\ lines[2] # 0
     /\ lines[1] + lines[2] = -3

FlowOf(lines, forced) ==
  [i \in DOMAIN lines |-> IF forced THEN "override" ELSE IF lines[i] < 0 THEN "expense" ELSE "income"]

AnyUndated == \E a \in Accounts : starts[a] = "none"
AllEarly == \A a \in Accounts : starts[a] = "early"

IsShallow ==
  IF filter = "none" THEN FALSE
  ELSE IF AnyUndated THEN TRUE
  ELSE IF filter = "to_only" THEN TRUE
  ELSE IF filter = "from_early" THEN ~AllEarly
  ELSE FALSE

HasCompleteFrom == IsShallow /\ ~AnyUndated

StateOf ==
  IF ~hasRows /\ ~IsShallow THEN "empty"
  ELSE IF IsShallow THEN "partial"
  ELSE "ready"

AmountStateOf ==
  IF ~hasRows THEN "none"
  ELSE IF rowAmount = "unknown" THEN "needs_review"
  ELSE "ready"

BaseStateOf ==
  IF ~hasRows THEN "none"
  ELSE IF rowAmount = "unknown" THEN "needs_review"
  ELSE IF rowRate = "missing" THEN "missing_rate"
  ELSE "ready"

SurfaceOf ==
  IF answer.state = "none" THEN "none"
  ELSE IF answer.state = "empty" THEN
    IF filter = "none" THEN "no_data" ELSE "no_match"
  ELSE IF answer.state = "partial" THEN
    IF hasRows THEN "partial_table" ELSE "partial_no_match"
  ELSE "table"

Init ==
  /\ holder = 0
  /\ receipt = FALSE
  /\ commits = 0
  /\ drift = FALSE
  /\ staleCommit = FALSE
  /\ emitted = FALSE
  /\ accountsRead = FALSE
  /\ accountHit = FALSE
  /\ activity = "list"
  /\ parts = <<>>
  /\ flows = <<>>
  /\ stale = TRUE
  /\ override = FALSE
  /\ manual = FALSE
  /\ file = "upload"
  /\ stored = FALSE
  /\ edits = {}
  /\ locks = {}
  /\ starts = [a \in Accounts |-> "late"]
  /\ filter = "none"
  /\ hasRows = TRUE
  /\ rowAmount = "known"
  /\ rowRate = "known"
  /\ answer = NoAnswer
  /\ surface = "none"

SetStart(a, start) ==
  /\ starts' = [starts EXCEPT ![a] = start]
  /\ answer' = NoAnswer
  /\ surface' = "none"
  /\ UNCHANGED <<filter, hasRows, rowAmount, rowRate, edits, locks>>

SetFilter(next) ==
  /\ filter' = next
  /\ answer' = NoAnswer
  /\ surface' = "none"
  /\ UNCHANGED <<starts, hasRows, rowAmount, rowRate, edits, locks>>

SetRow(rows, amount, rate) ==
  /\ edits' = {}
  /\ locks' = {}
  /\ hasRows' = rows
  /\ rowAmount' = amount
  /\ rowRate' = rate
  /\ answer' = NoAnswer
  /\ surface' = "none"
  /\ UNCHANGED <<starts, filter>>

ReadList ==
  /\ answer' = [
       state |-> StateOf,
       hasCompleteFrom |-> HasCompleteFrom,
       amountState |-> AmountStateOf,
       baseState |-> BaseStateOf
     ]
  /\ surface' = "none"
  /\ UNCHANGED <<starts, filter, hasRows, rowAmount, rowRate, edits, locks>>

RenderSurface ==
  /\ answer.state # "none"
  /\ surface' = SurfaceOf
  /\ UNCHANGED <<starts, filter, hasRows, rowAmount, rowRate, answer, edits, locks>>

ReadDetail ==
  /\ hasRows
  /\ answer.state # "none"
  /\ surface' = "sheet"
  /\ UNCHANGED <<starts, filter, hasRows, rowAmount, rowRate, answer, edits, locks>>

Edit(field) ==
  /\ surface = "sheet"
  /\ edits' = edits \cup {field}
  /\ locks' = IF field = "tags" THEN locks ELSE locks \cup {field}
  /\ UNCHANGED <<starts, filter, hasRows, rowAmount, rowRate, answer, surface>>

ListStep ==
  \/ ReadDetail
  \/ \E field \in Editable : Edit(field)
  \/ \E a \in Accounts, start \in Starts : SetStart(a, start)
  \/ \E next \in Filters : SetFilter(next)
  \/ \E rows \in BOOLEAN, amount \in Amounts, rate \in Rates : SetRow(rows, amount, rate)
  \/ ReadList
  \/ RenderSurface

Create(isManual, fields) ==
  /\ Init
  /\ isManual
  /\ stale' = FALSE
  /\ manual' = isManual
  /\ edits' = fields
  /\ locks' = fields
  /\ activity' = "create"
  /\ UNCHANGED <<starts, filter, hasRows, rowAmount, rowRate, answer, surface,
                 parts, flows, override, file, stored>>

SaveSplits(lines) ==
  /\ Balanced(lines)
  /\ parts' = lines
  /\ flows' = FlowOf(lines, override)
  /\ stale' = FALSE
  /\ activity' = "saved"
  /\ UNCHANGED <<listVars, override, manual, file, stored>>

SetOverride(value) ==
  /\ override' = value
  /\ flows' = FlowOf(parts, value)
  /\ edits' = edits \cup {"flow_type_override"}
  /\ locks' = locks \cup {"flow_type_override"}
  /\ UNCHANGED <<starts, filter, hasRows, rowAmount, rowRate, answer, surface,
                 parts, stale, activity, manual, file, stored>>

Attach(inserted) ==
  /\ file = "upload"
  /\ stored' = inserted
  /\ file' = IF inserted THEN "attached" ELSE "upload"
  /\ UNCHANGED <<listVars, activity, parts, flows, stale, override, manual>>

Detach(confirmed) ==
  /\ file = "attached"
  /\ stored' = ~confirmed
  /\ file' = IF confirmed THEN "removed" ELSE "attached"
  /\ UNCHANGED <<listVars, activity, parts, flows, stale, override, manual>>

LedgerStep ==
  \/ /\ activity = "list"
     /\ ListStep
     /\ UNCHANGED detailVars
  \/ \E allowed \in BOOLEAN, fields \in SUBSET {"notes", "category_id"} : Create(allowed, fields)
  \/ /\ activity = "list" /\ surface = "sheet" /\ rowAmount = "known"
     /\ starts = [a \in Accounts |-> "late"] /\ filter = "none" /\ rowRate = "known" /\ edits = {}
     /\ activity' = "detail"
     /\ UNCHANGED <<listVars, parts, flows, stale, override, manual, file, stored>>
  \/ /\ activity \in {"detail", "saved", "create"}
     /\ \/ \E lines \in Drafts : SaveSplits(lines)
        \/ \E value \in BOOLEAN : SetOverride(value)
        \/ \E inserted \in BOOLEAN : Attach(inserted)
        \/ \E confirmed \in BOOLEAN : Detach(confirmed)

Reserve(writer) ==
  /\ holder = 0
  /\ ~receipt
  /\ holder' = writer
  /\ UNCHANGED <<receipt, commits, drift, staleCommit, emitted>>

CommitInverse(writer) ==
  /\ holder = writer
  /\ ~drift
  /\ holder' = 0
  /\ commits' = commits + 1
  /\ receipt' = TRUE
  /\ staleCommit' = drift
  /\ UNCHANGED <<drift, emitted>>

RollbackOrRestart ==
  /\ holder' = 0
  /\ UNCHANGED <<receipt, commits, drift, staleCommit, emitted>>

ChangeTarget ==
  /\ drift' = TRUE
  /\ UNCHANGED <<holder, receipt, commits, staleCommit, emitted>>

EmitAudit ==
  /\ receipt
  /\ emitted' = TRUE
  /\ UNCHANGED <<holder, receipt, commits, drift, staleCommit>>

Search(allowed, matched) ==
  /\ accountsRead' = allowed
  /\ accountHit' = (allowed /\ matched)

Next ==
  \/ /\ LedgerStep
     /\ UNCHANGED <<undoVars, searchVars>>
  \/ /\ Init
     /\ activity' = "undo"
     /\ UNCHANGED <<listVars, parts, flows, stale, override, manual, file, stored, undoVars, searchVars>>
  \/ /\ activity = "undo"
     /\ UNCHANGED <<listVars, detailVars>>
     /\ \/ /\ UNCHANGED searchVars
           /\ \/ \E writer \in 1..2 : Reserve(writer) \/ CommitInverse(writer)
              \/ RollbackOrRestart
              \/ ChangeTarget
              \/ EmitAudit
        \/ /\ UNCHANGED undoVars
           /\ \E allowed, matched \in BOOLEAN : Search(allowed, matched)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ activity \in {"list", "create", "detail", "saved", "undo"}
  /\ holder \in 0..2
  /\ commits \in 0..2
  /\ receipt \in BOOLEAN /\ drift \in BOOLEAN
  /\ staleCommit \in BOOLEAN /\ emitted \in BOOLEAN
  /\ accountsRead \in BOOLEAN /\ accountHit \in BOOLEAN
  /\ parts \in Drafts
  /\ flows \in [DOMAIN parts -> {"income", "expense", "override"}]
  /\ stale \in BOOLEAN /\ manual \in BOOLEAN /\ override \in BOOLEAN
  /\ stored \in BOOLEAN
  /\ file \in {"upload", "attached", "removed"}
  /\ edits \subseteq Editable
  /\ locks \subseteq (Editable \cup {"flow_type"})
  /\ starts \in [Accounts -> Starts]
  /\ filter \in Filters
  /\ hasRows \in BOOLEAN
  /\ rowAmount \in Amounts
  /\ rowRate \in Rates
  /\ answer \in [
       state : ReadStates,
       hasCompleteFrom : BOOLEAN,
       amountState : AmountStates,
       baseState : BaseStates
     ]
  /\ surface \in Surfaces

NoFilterNeverPartial ==
  filter = "none" => answer.state # "partial"

PartialNeverNoData ==
  answer.state = "partial" => surface # "no_data"

UnknownAmountHidesBaseRate ==
  answer.amountState = "needs_review" => answer.baseState = "needs_review"

MissingRateNeverReady ==
  (answer.state \in {"ready", "partial"} /\ hasRows /\ rowAmount = "known" /\ rowRate = "missing")
    => answer.baseState = "missing_rate"

OnlyEditedFieldsLock ==
  locks = (edits \cap Lockable)

SheetHasVisibleRow ==
  surface = "sheet" => hasRows /\ answer.state \in {"ready", "partial"}

I1_splits_sum_to_parent ==
  Balanced(parts)

SaveClearsStale ==
  activity = "saved" => ~stale /\ "splits_stale" \notin locks

OverrideReachesEverySplit ==
  flows = FlowOf(parts, override)

ManualCreateOnly ==
  activity = "create" => manual /\ locks \subseteq {"category_id", "notes", "flow_type_override"}

VaultMatchesRow ==
  stored = (file = "attached")

UndoAtMostOnce ==
  commits <= 1 /\ (receipt = (commits = 1))

NoStaleUndo ==
  ~staleCommit

AuditRequiresReceipt ==
  emitted => receipt

AccountScope ==
  accountHit => accountsRead

====
