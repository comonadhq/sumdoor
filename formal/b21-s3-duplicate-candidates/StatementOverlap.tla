---- MODULE StatementOverlap ----
EXTENDS Naturals

VARIABLES before, current, origin, prior, stage, preview, decision, remembered,
          evidence, writes, notices
inputs == <<before, current, origin, prior>>
stored == <<decision, remembered, evidence, writes, notices>>
vars == <<inputs, stage, preview, stored>>
Final == {"merged", "dismissed"}
Allowed == origin \in {"import", "live"}
Eligible == Allowed /\ current # 0

Init ==
  /\ before \in {0, 4, 5}
  /\ current \in {0, 4, 5}
  /\ origin \in {"live", "import", "foreign", "cancelled", "failed"}
  /\ prior \in {"none", "open"} \cup Final
  /\ stage = 0
  /\ preview = 0
  /\ decision = prior
  /\ remembered = IF prior \in Final THEN prior ELSE "none"
  /\ evidence = 0
  /\ writes = 0
  /\ notices = 0

Preview ==
  /\ stage = 0
  /\ preview' = IF origin = "foreign" THEN 0 ELSE before
  /\ stage' = 1
  /\ UNCHANGED <<inputs, stored>>

Detect ==
  /\ stage \in {1, 2}
  /\ IF Eligible /\ decision = "none"
     THEN /\ decision' = "open"
          /\ evidence' = current
          /\ writes' = writes + 1
          /\ notices' = IF origin = "live" THEN notices + 1 ELSE notices
     ELSE UNCHANGED <<decision, evidence, writes, notices>>
  /\ stage' = stage + 1
  /\ UNCHANGED <<inputs, preview, remembered>>

Decide ==
  /\ Allowed
  /\ stage = 2
  /\ decision = "open"
  /\ decision' \in Final
  /\ remembered' = decision'
  /\ UNCHANGED <<inputs, stage, preview, evidence, writes, notices>>

Next == Preview \/ Detect \/ Decide \/ (stage = 3 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

ReadOnly == stage <= 1 => decision = prior /\ writes = 0 /\ evidence = 0 /\ notices = 0
Isolation == /\ (origin = "foreign" => preview = 0)
             /\ (~Allowed => writes = 0 /\ decision = prior)
DecisionMemory == remembered \in Final => decision = remembered
FreshEvidence ==
  /\ (stage > 0 /\ origin # "foreign" => preview = before)
  /\ (stage >= 2 => IF Eligible /\ prior = "none"
                    THEN writes = 1 /\ evidence = current
                    ELSE writes = 0 /\ evidence = 0)
LiveOnly == notices = IF origin = "live" THEN writes ELSE 0
Completion == <>(stage = 3)
====
