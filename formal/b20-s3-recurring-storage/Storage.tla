---- MODULE Storage ----
EXTENDS Naturals, FiniteSets

VARIABLES visibleDays, stored, stage, refused, proposed, merchant, remembered, original, canonical, active, memory,
          invoice, paid, link, confirmed, structural, signal, foreign

history == <<original, canonical, active, memory, visibleDays, stored, stage>>
decisions == <<refused, proposed, merchant, remembered>>
settlement == <<invoice, paid, link>>
classification == <<confirmed, structural, signal>>
vars == <<history, decisions, settlement, classification, foreign>>

Targets == {1, 2}
Payers == {3, 4}
Streams == {"rent", "phone"}
Winners == {"old", "winner"}
ForeignRow == <<"old", "paid", {1}>>
RekeyOwner(rowSpace, name) == IF rowSpace = 1 /\ name = "old" THEN "winner" ELSE name
Resolve(id) == IF id = 0 THEN {} ELSE {id}
LastSeen(days) == IF days = {} THEN 0 ELSE CHOOSE d \in days : \A other \in days : d >= other
Stages == {"early_detection", "mature", "tombstoned"}
Advance(current, incoming, fresh) ==
  IF fresh THEN incoming
  ELSE IF current = "tombstoned" \/ incoming = "early_detection" THEN current ELSE incoming
Classify(c, k) == IF k THEN "transfer" ELSE IF c THEN "essential_regular" ELSE "uncategorised"
Dismissed(existing, sameRule, members, evidence) ==
  \/ members \cap memory # {}
  \/ original \in evidence
  \/ ~existing /\ sameRule

Init ==
  /\ visibleDays = {1} /\ stored = 1
  /\ stage = "early_detection"
  /\ original = 1
  /\ canonical = 1
  /\ active = {1}
  /\ memory = {1}
  /\ refused = {}
  /\ proposed = {}
  /\ merchant = [s \in Streams |-> IF s = "rent" THEN "old" ELSE "winner"]
  /\ remembered = "old"
  /\ invoice = "absent"
  /\ link = FALSE
  /\ paid = FALSE
  /\ confirmed = FALSE
  /\ structural = FALSE
  /\ signal = "uncategorised"
  /\ foreign = ForeignRow

Dismiss ==
  /\ refused' = refused \cup {1}
  /\ proposed' = proposed \ {1}
  /\ UNCHANGED <<merchant, remembered, history, settlement, classification, foreign>>

Propose ==
  /\ \E payer \in Payers, target \in Targets :
       /\ payer # target
       /\ proposed' = IF target \in refused /\ Dismissed(FALSE, TRUE, {}, {})
                      THEN proposed ELSE proposed \cup {target}
  /\ UNCHANGED <<refused, merchant, remembered, history, settlement, classification, foreign>>

Rekey ==
  /\ merchant' = [s \in Streams |-> RekeyOwner(1, merchant[s])]
  /\ remembered' = RekeyOwner(1, remembered)
  /\ foreign' = [foreign EXCEPT ![1] = RekeyOwner(2, @)]
  /\ UNCHANGED <<refused, proposed, history, settlement, classification>>

Recheck ==
  /\ canonical' \in {0, original, 2, 3}
  /\ active' = Resolve(canonical')
  /\ memory' = Resolve(canonical')
  /\ visibleDays' \in SUBSET (1..3)
  /\ stored' = LastSeen(visibleDays')
  /\ UNCHANGED <<stage, original, decisions, settlement, classification, foreign>>

Record ==
  /\ \E day \in 1..3, incoming \in Stages :
       /\ visibleDays' = visibleDays \cup {day}
       /\ stored' = IF day >= stored THEN day ELSE stored
       /\ stage' = IF day < stored THEN stage ELSE Advance(stage, incoming, day \notin visibleDays)
  /\ UNCHANGED <<original, canonical, active, memory, decisions, settlement, classification, foreign>>

Receive ==
  /\ invoice' = IF paid \/ link THEN "paid" ELSE "expected"
  /\ paid' = (paid \/ link)
  /\ UNCHANGED <<link, history, decisions, classification, foreign>>

Match ==
  /\ link' = TRUE
  /\ invoice' = "paid"
  /\ paid' = TRUE
  /\ UNCHANGED <<history, decisions, classification, foreign>>

Unmatch ==
  /\ link
  /\ link' = FALSE
  /\ invoice' = "expected"
  /\ paid' = FALSE
  /\ UNCHANGED <<history, decisions, classification, foreign>>

ManualPayment ==
  /\ invoice # "absent"
  /\ ~link
  /\ paid' = TRUE
  /\ invoice' = "paid"
  /\ UNCHANGED <<link, history, decisions, classification, foreign>>

ClassifyMember ==
  /\ confirmed' \in BOOLEAN
  /\ structural' \in BOOLEAN
  /\ signal' = Classify(confirmed', structural')
  /\ UNCHANGED <<history, decisions, settlement, foreign>>

Next == Record \/ Dismiss \/ Propose \/ Rekey \/ Recheck \/ Receive \/ Match \/ Unmatch \/ ManualPayment \/ ClassifyMember
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ refused \subseteq {1}
  /\ proposed \subseteq Targets
  /\ merchant \in [Streams -> Winners]
  /\ remembered \in Winners
  /\ original = 1
  /\ canonical \in 0..3
  /\ stage \in Stages /\ visibleDays \subseteq 1..3 /\ stored \in 0..3
  /\ active \subseteq 1..3 /\ memory \subseteq 1..3
  /\ invoice \in {"absent", "paid", "expected"}
  /\ paid \in BOOLEAN /\ link \in BOOLEAN
  /\ confirmed \in BOOLEAN /\ structural \in BOOLEAN
  /\ signal \in {"essential_regular", "transfer", "uncategorised"}
Isolation == foreign = ForeignRow
Target ==
  /\ refused \cap proposed = {} /\ 2 \notin refused
  /\ ~Dismissed(TRUE, TRUE, {}, {})
TwoRules ==
  /\ Cardinality(DOMAIN merchant) = 2
  /\ merchant["phone"] = "winner" /\ merchant["rent"] = remembered
  /\ LET sameRule == merchant["phone"] = remembered
     IN /\ ~Dismissed(TRUE, sameRule, {4}, {4})
        /\ Dismissed(FALSE, sameRule, {4}, {4}) = sameRule
  /\ active # {} => Dismissed(FALSE, "old" = remembered, active, {})
Current ==
  /\ \A incoming \in Stages :
       /\ Advance(stage, incoming, TRUE) = incoming
       /\ LET nextStage == Advance(stage, incoming, FALSE)
          IN /\ (stage = "tombstoned" => nextStage = "tombstoned")
             /\ (stage = "mature" => nextStage # "early_detection")
             /\ (incoming = "tombstoned" => nextStage = "tombstoned")
             /\ (stage = "early_detection" => nextStage = incoming)
  /\ active = Resolve(canonical) /\ memory = active /\ stored = LastSeen(visibleDays)
  /\ Dismissed(TRUE, FALSE, {}, {original})
  /\ active # {} => Dismissed(TRUE, FALSE, active, {})
PaidStaysPaid == (paid <=> invoice = "paid") /\ (link => paid)
ConfirmedOnly == (signal = "essential_regular" <=> (confirmed /\ ~structural)) /\ (structural <=> signal = "transfer")
====
