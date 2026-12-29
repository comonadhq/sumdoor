---- MODULE Flow ----
EXTENDS Integers

VARIABLES reports, transactions, custom, period, basis, requested, selected, detail, revision, shown, filter, parents
principal == <<reports, transactions, custom>>
query == <<period, basis>>
vars == <<principal, query, requested, selected, detail, revision, shown, filter, parents>>
categories == {"market", "rent", "foreign"}
matches(ids) == IF ids = {} THEN {"purchase", "split"}
                ELSE (IF "market" \in ids THEN {"purchase"} ELSE {})
                  \cup (IF ids \cap {"market", "rent"} # {} THEN {"split"} ELSE {})
periods == {1, 2}
bases == {"cash", "accrual"}
keys == {"mine", "other"} \X periods \X bases
current == <<"mine", period, basis>>

Init ==
  /\ filter = {} /\ parents = matches({})
  /\ reports \in BOOLEAN /\ transactions \in BOOLEAN /\ custom \in BOOLEAN
  /\ period \in periods /\ basis \in bases
  /\ requested = <<"none", 0, "none">> /\ selected = FALSE /\ detail = FALSE
  /\ revision = 0 /\ shown = IF reports THEN 0 ELSE -1

Navigate ==
  /\ period' \in periods /\ basis' \in bases
  /\ requested' = <<"none", 0, "none">> /\ selected' = FALSE /\ detail' = FALSE
  /\ UNCHANGED <<principal, revision, shown, filter, parents>>

Select ==
  /\ reports
  /\ selected' = ~selected
  /\ requested' = <<"none", 0, "none">> /\ detail' = FALSE
  /\ UNCHANGED <<principal, query, revision, shown, filter, parents>>

Inspect ==
  /\ requested' \in keys
  /\ detail' = (reports /\ transactions /\ requested' = current)
  /\ UNCHANGED <<principal, query, selected, revision, shown, filter, parents>>

Refresh ==
  /\ revision' = 1 - revision
  /\ shown' = IF reports THEN revision' ELSE -1
  /\ UNCHANGED <<principal, query, requested, selected, detail, filter, parents>>

Filter ==
  /\ transactions
  /\ filter' \in SUBSET categories
  /\ parents' = matches(filter')
  /\ UNCHANGED <<principal, query, requested, selected, detail, revision, shown>>

Next == Filter \/ Navigate \/ Select \/ Inspect \/ Refresh
Spec == Init /\ [][Next]_vars
TypeOK == /\ period \in periods /\ basis \in bases /\ detail \in BOOLEAN
          /\ requested \in keys \cup {<<"none", 0, "none">>} /\ revision \in {0, 1}
Privacy == detail => (reports /\ transactions)
Identity == detail => requested = current
ReadBack == shown = IF reports THEN revision ELSE -1
Drill == (reports /\ transactions /\ requested = current) => detail
Category == /\ ("purchase" \in parents) = (filter = {} \/ "market" \in filter)
            /\ ("split" \in parents) = (filter = {} \/ "rent" \in filter \/ "market" \in filter)
            /\ "foreign" \notin parents
====
