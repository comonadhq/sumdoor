---- MODULE InboxMatching ----
EXTENDS Integers, FiniteSets

VARIABLES eligible, count, start, target, calibrated, floor, auto, state, links, removed
facts == <<eligible, count, start, target>>
profile == <<calibrated, floor, auto>>
vars == <<facts, profile, state, links, removed>>
Candidates == {1, 2}
Clamp(x, lo, hi) == IF x < lo THEN lo ELSE IF x > hi THEN hi ELSE x
Adjusted == IF count < 20 THEN 600 ELSE Clamp(target, start - 30, start + 30)
Above(x) == Clamp(x + 300, 880, 950)

Init ==
  /\ eligible \in SUBSET Candidates
  /\ count \in {19,20} /\ start \in {550,600,850} /\ target \in {550,850}
  /\ calibrated = FALSE /\ floor = start /\ auto = Above(start)
  /\ state = [t \in Candidates |-> "none"]
  /\ links = {} /\ removed = {}

Calibrate ==
  /\ ~calibrated
  /\ calibrated' = TRUE /\ floor' = Adjusted /\ auto' = Above(Adjusted)
  /\ UNCHANGED <<facts, state, links, removed>>

Suggest(t) ==
  /\ calibrated /\ t \in eligible \ removed /\ state[t] \in {"none","superseded"} /\ links = {}
  /\ state' = [state EXCEPT ![t] = "open"]
  /\ links' = links
  /\ UNCHANGED <<facts, profile, removed>>

Confirm(t) ==
  /\ state[t] = "open" /\ links = {} /\ t \notin removed
  /\ state' = [i \in Candidates |-> IF i = t THEN "confirmed"
       ELSE IF state[i] = "open" THEN "superseded" ELSE state[i]]
  /\ links' = {t}
  /\ UNCHANGED <<facts, profile, removed>>

Decline(t) ==
  /\ state[t] = "open"
  /\ state' = [state EXCEPT ![t] = "declined"]
  /\ UNCHANGED <<facts, profile, links, removed>>

Unmatch(t) ==
  /\ links = {t}
  /\ links' = {}
  /\ state' = [state EXCEPT ![t] = "expired"]
  /\ UNCHANGED <<facts, profile, removed>>

Expire(t) ==
  /\ state[t] = "open"
  /\ removed' = removed \cup {t}
  /\ state' = [state EXCEPT ![t] = "expired"]
  /\ UNCHANGED <<facts, profile, links>>

Restore(t) ==
  /\ t \in removed
  /\ removed' = removed \ {t}
  /\ state' = [state EXCEPT ![t] = IF links = {} THEN "open" ELSE "expired"]
  /\ UNCHANGED <<facts, profile, links>>

Replay == calibrated /\ UNCHANGED vars
Next == Calibrate \/ Replay \/ (\E t \in Candidates :
  Suggest(t) \/ Confirm(t) \/ Decline(t) \/ Unmatch(t) \/ Expire(t) \/ Restore(t))
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ state \in [Candidates -> {"none","open","confirmed","declined","expired","superseded"}]
  /\ links \subseteq Candidates /\ removed \subseteq Candidates /\ calibrated \in BOOLEAN
ExplicitLink == links = {t \in Candidates : state[t] = "confirmed"}
SingleLink == Cardinality(links) <= 1
Alternatives == \A t \in Candidates :
  (state[t] = "superseded" /\ links = {}) => ENABLED Suggest(t)
EligibleOnly == \A t \in Candidates : state[t] \in {"open","confirmed"} =>
  (t \in eligible /\ t \notin removed /\ calibrated)
Bounded == floor \in 550..850 /\ auto = Above(floor) /\
  (calibrated => IF count < 20 THEN floor = 600 ELSE floor \in (start - 30)..(start + 30))
Stable == calibrated => floor = Adjusted
====
