---- MODULE InboxScorer ----
EXTENDS Naturals

VARIABLES raw, penalty, floor, available, expected, intact, step, confidence, proposal, accepted
facts == <<raw, penalty, floor, available, expected, intact>>
vars == <<facts, step, confidence, proposal, accepted>>
Scores == {0, 549, 550, 599, 600, 604, 719, 720, 849, 850, 899, 900, 1000}
Floors == {550, 600, 850}
Penalties == {0, 1, 350}

Init ==
  /\ raw \in Scores /\ penalty \in Penalties /\ floor \in Floors
  /\ available \in BOOLEAN /\ expected \in BOOLEAN /\ intact \in BOOLEAN
  /\ step = "start" /\ confidence = 0 /\ proposal = "none" /\ accepted = FALSE

Score ==
  /\ step = "start"
  /\ confidence' = IF raw >= penalty THEN raw - penalty ELSE 0
  /\ step' = "scored"
  /\ UNCHANGED <<facts, proposal, accepted>>

Classify ==
  /\ step = "scored"
  /\ proposal' = IF available /\ confidence >= floor
                 THEN IF confidence >= 720 THEN "high_confidence" ELSE "suggested"
                 ELSE "none"
  /\ step' = "classified"
  /\ UNCHANGED <<facts, confidence, accepted>>

Verify ==
  /\ step = "classified"
  /\ accepted' = (intact /\ ((proposal # "none") = expected))
  /\ step' = "done"
  /\ UNCHANGED <<facts, confidence, proposal>>

Next == Score \/ Classify \/ Verify \/ (step = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ raw \in Scores /\ penalty \in Penalties /\ floor \in Floors
  /\ available \in BOOLEAN /\ expected \in BOOLEAN /\ intact \in BOOLEAN
  /\ step \in {"start", "scored", "classified", "done"}
  /\ confidence \in 0..1000 /\ accepted \in BOOLEAN
  /\ proposal \in {"none", "suggested", "high_confidence"}

Bounded == step # "start" =>
  /\ confidence <= raw
  /\ IF penalty >= raw THEN confidence = 0 ELSE confidence + penalty = raw
WithholdMissing == ~available => proposal = "none"
Threshold == (available /\ step \in {"classified", "done"}) =>
  /\ ((proposal # "none") = (confidence >= floor))
  /\ ((proposal = "high_confidence") = (confidence >= 720 /\ confidence >= floor))
Reviewed == accepted = (step = "done" /\ intact /\ (expected = (proposal # "none")))
====
