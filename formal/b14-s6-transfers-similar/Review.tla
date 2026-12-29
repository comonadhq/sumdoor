----------------------------- MODULE Review -----------------------------
EXTENDS Naturals

VARIABLES owner, cost, open, linked, refusals, shown, candidates, selected,
          stale, written, audits, replayed

pair == <<open, linked, refusals, shown>>
rule == <<candidates, selected, stale, written, audits, replayed>>
facts == <<owner, cost>>
vars == <<facts, pair, rule>>
Legs == {"debit", "credit"}
Matches == {"first", "second"}

Init ==
  /\ owner \in BOOLEAN /\ cost \in {"unknown", "zero", "positive"}
  /\ open = TRUE /\ linked = {} /\ refusals = 0 /\ shown = "none"
  /\ candidates = {} /\ selected = {} /\ stale = FALSE
  /\ written = {} /\ audits = 0 /\ replayed = FALSE

Link ==
  /\ owner /\ linked = {}
  /\ open' = FALSE /\ linked' = Legs /\ refusals' = 0
  /\ shown' = IF cost = "unknown" THEN "unavailable" ELSE cost
  /\ UNCHANGED <<facts, rule>>

Unlink ==
  /\ owner /\ linked = Legs
  /\ linked' = {} /\ shown' = "none"
  /\ UNCHANGED <<facts, open, refusals, rule>>

Reject ==
  /\ owner /\ (open \/ linked = Legs)
  /\ open' = FALSE /\ linked' = {} /\ refusals' = 1 /\ shown' = "none"
  /\ UNCHANGED <<facts, rule>>

Discover ==
  /\ owner /\ candidates = {}
  /\ candidates' = Matches
  /\ UNCHANGED <<facts, pair, selected, stale, written, audits, replayed>>

Preview ==
  /\ owner /\ candidates # {} /\ audits = 0
  /\ selected' \in (SUBSET candidates) \ {{}}
  /\ stale' = FALSE
  /\ UNCHANGED <<facts, pair, candidates, written, audits, replayed>>

Edit ==
  /\ selected # {} /\ audits = 0
  /\ stale' = TRUE
  /\ UNCHANGED <<facts, pair, candidates, selected, written, audits, replayed>>

Apply ==
  /\ owner /\ selected # {} /\ ~stale /\ audits = 0
  /\ written' = selected
  /\ audits' = audits + 1
  /\ UNCHANGED <<facts, pair, candidates, selected, stale, replayed>>

Replay ==
  /\ audits = 1 /\ ~replayed
  /\ replayed' = TRUE
  /\ UNCHANGED <<facts, pair, candidates, selected, stale, written, audits>>

Next == Link \/ Unlink \/ Reject \/ Discover \/ Preview \/ Edit \/ Apply \/ Replay
        \/ (~owner /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ owner \in BOOLEAN /\ open \in BOOLEAN /\ linked \subseteq Legs
  /\ refusals \in 0..1 /\ audits \in 0..1 /\ replayed \in BOOLEAN
  /\ candidates \subseteq Matches /\ selected \subseteq candidates
  /\ stale \in BOOLEAN /\ written \subseteq Matches
  /\ shown \in {"none", "unavailable", "zero", "positive"}
PairVisible == linked # {} => (linked = Legs /\ ~open /\ refusals = 0)
RejectionRemembered == refusals = 1 => (~open /\ linked = {})
Estimate ==
  /\ (linked = {}) = (shown = "none")
  /\ linked # {} => shown = (IF cost = "unknown" THEN "unavailable" ELSE cost)
ExactSelection ==
  /\ written = (IF audits = 1 THEN selected ELSE {})
  /\ stale => audits = 0
  /\ replayed => audits = 1
SpaceBound == ~owner => (open /\ linked = {} /\ refusals = 0 /\ candidates = {} /\ audits = 0)
=========================================================================
