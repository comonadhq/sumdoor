---- MODULE TransactionsQueries ----
EXTENDS Integers, FiniteSets

Spaces == {"s1", "s2"}
LoopbackHosts == {"127.0.0.1", "localhost", "::1"}
RemoteHosts == {"db.example.com", "0.0.0.0"}
AllHosts == LoopbackHosts \cup RemoteHosts
SearchModes == {"fts", "trgm"}
Limits == {1, 50, 200}

\* Six representative rows across two Spaces covering visible, excluded, hidden, and cross-Space rows.
RowIds == {1, 2, 3, 4, 5, 6}
RowSpace(r) == IF r = 6 THEN "s2" ELSE "s1"
RowDate(r) ==
  IF r = 1 THEN 3
  ELSE IF r = 2 THEN 2
  ELSE IF r = 3 THEN 2
  ELSE IF r = 4 THEN 1
  ELSE IF r = 5 THEN 1
  ELSE 3
RowStatus(r) == IF r = 2 THEN "excluded" ELSE "posted"
RowHidden(r) == r \in {4, 5}
RowFtsMatch(r) == r \in {1, 4}
RowTrgmMatch(r) == r \in {2, 3, 5}

Visible(r) == ~RowHidden(r)

StrictlyBefore(r, curDate, curId) ==
  \/ RowDate(r) < curDate
  \/ (RowDate(r) = curDate /\ r < curId)

VARIABLES
  lastKind,
  lastSpace,
  lastCurDate,
  lastCurId,
  lastLimit,
  lastCursorMode,
  lastMode,
  lastRows,
  lastHost

vars == <<lastKind, lastSpace, lastCurDate, lastCurId, lastLimit, lastCursorMode, lastMode, lastRows, lastHost>>

Init ==
  /\ lastKind = "init"
  /\ lastSpace = "s1"
  /\ lastCurDate = 0
  /\ lastCurId = 0
  /\ lastLimit = 50
  /\ lastCursorMode = "none"
  /\ lastMode = "none"
  /\ lastRows = {}
  /\ lastHost = "127.0.0.1"

ListPage(space, curDate, curId, limit) ==
  /\ space \in Spaces
  /\ curDate \in {0, 2, 4}
  /\ curId \in {0, 2, 7}
  /\ limit \in Limits
  /\ LET eligible ==
           { r \in RowIds :
               /\ RowSpace(r) = space
               /\ Visible(r)
               /\ (curDate = 0 \/ StrictlyBefore(r, curDate, curId)) }
     IN /\ lastKind' = "list"
        /\ lastSpace' = space
        /\ lastCurDate' = curDate
        /\ lastCurId' = curId
        /\ lastLimit' = limit
        /\ lastCursorMode' = "none"
        /\ lastMode' = "none"
        /\ lastRows' = eligible
        /\ lastHost' = "127.0.0.1"

GetById(space, rowId) ==
  /\ space \in Spaces
  /\ rowId \in RowIds
  /\ LET found ==
           IF RowSpace(rowId) = space /\ Visible(rowId)
           THEN {rowId}
           ELSE {}
     IN /\ lastKind' = "get"
        /\ lastSpace' = space
        /\ lastCurDate' = 0
        /\ lastCurId' = 0
        /\ lastLimit' = 1
        /\ lastCursorMode' = "none"
        /\ lastMode' = "none"
        /\ lastRows' = found
        /\ lastHost' = "127.0.0.1"

SearchPage(space, cursorMode, queryKind) ==
  /\ space \in Spaces
  /\ cursorMode \in (SearchModes \cup {"none"})
  /\ queryKind \in {"fts_hit", "trgm_hit", "miss"}
  /\ LET ftsRows ==
           IF queryKind = "fts_hit"
           THEN { r \in RowIds : RowSpace(r) = space /\ Visible(r) /\ RowFtsMatch(r) }
           ELSE {}
         trgmRows ==
           IF queryKind = "trgm_hit"
           THEN { r \in RowIds : RowSpace(r) = space /\ Visible(r) /\ RowTrgmMatch(r) }
           ELSE {}
         chosenMode ==
           IF cursorMode # "none" THEN cursorMode
           ELSE IF ftsRows # {} THEN "fts"
           ELSE IF trgmRows # {} THEN "trgm"
           ELSE "none"
         rows ==
           IF chosenMode = "fts" THEN ftsRows
           ELSE IF chosenMode = "trgm" THEN trgmRows
           ELSE {}
     IN /\ lastKind' = "search"
        /\ lastSpace' = space
        /\ lastCurDate' = 0
        /\ lastCurId' = 0
        /\ lastLimit' = 50
        /\ lastCursorMode' = cursorMode
        /\ lastMode' = chosenMode
        /\ lastRows' = rows
        /\ lastHost' = "127.0.0.1"

OpenOwnerHelper(host) ==
  /\ host \in AllHosts
  /\ host \in LoopbackHosts
  /\ lastKind' = "owner"
  /\ lastSpace' = "s1"
  /\ lastCurDate' = 0
  /\ lastCurId' = 0
  /\ lastLimit' = 50
  /\ lastCursorMode' = "none"
  /\ lastMode' = "none"
  /\ lastRows' = {}
  /\ lastHost' = host

Next ==
  \/ \E s \in Spaces, d \in {0, 2, 4}, i \in {0, 2, 7}, l \in Limits : ListPage(s, d, i, l)
  \/ \E s \in Spaces, r \in RowIds : GetById(s, r)
  \/ \E s \in Spaces, cm \in (SearchModes \cup {"none"}), qk \in {"fts_hit", "trgm_hit", "miss"} :
       SearchPage(s, cm, qk)
  \/ \E h \in AllHosts : OpenOwnerHelper(h)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ lastKind \in {"init", "list", "get", "search", "owner"}
  /\ lastSpace \in Spaces
  /\ lastCurDate \in {0, 2, 4}
  /\ lastCurId \in {0, 2, 7}
  /\ lastLimit \in Limits
  /\ lastCursorMode \in (SearchModes \cup {"none"})
  /\ lastMode \in (SearchModes \cup {"none"})
  /\ lastRows \subseteq RowIds
  /\ lastHost \in AllHosts

SpaceIsolationSound ==
  lastKind \in {"list", "get", "search"} =>
    \A r \in lastRows : RowSpace(r) = lastSpace

HidingRuleSound ==
  /\ (lastKind \in {"list", "get", "search"} =>
        \A r \in lastRows : Visible(r))
  /\ ((lastKind = "list" /\ lastSpace = "s1" /\ lastCurDate = 0) =>
        \A r \in RowIds :
          (RowSpace(r) = "s1" /\ RowStatus(r) = "excluded" /\ ~RowHidden(r)) =>
            r \in lastRows)

SearchModeNeverMixes ==
  (lastKind = "search" /\ lastCursorMode # "none") =>
    lastMode = lastCursorMode

KeysetStrictOrder ==
  (lastKind = "list" /\ lastCurDate # 0) =>
    \A r \in lastRows : StrictlyBefore(r, lastCurDate, lastCurId)

OwnerHelperLoopbackOnly ==
  lastHost \in LoopbackHosts

====
