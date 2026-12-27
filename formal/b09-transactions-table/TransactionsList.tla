---- MODULE TransactionsList ----
EXTENDS Integers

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
  locks

vars == <<starts, filter, hasRows, rowAmount, rowRate, answer, surface, edits, locks>>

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

Next ==
  \/ ReadDetail
  \/ \E field \in Editable : Edit(field)
  \/ \E a \in Accounts, start \in Starts : SetStart(a, start)
  \/ \E next \in Filters : SetFilter(next)
  \/ \E rows \in BOOLEAN, amount \in Amounts, rate \in Rates : SetRow(rows, amount, rate)
  \/ ReadList
  \/ RenderSurface

Spec == Init /\ [][Next]_vars

TypeOK ==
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

====
