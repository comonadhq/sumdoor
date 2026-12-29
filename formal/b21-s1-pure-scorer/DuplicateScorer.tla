---- MODULE DuplicateScorer ----
EXTENDS Naturals

CONSTANTS Floor, Window, MaxTip
VARIABLES scope, reference, pending, flag, exact, similarity, dates, growth, rival,
          step, forward, backward, decision
facts == <<scope, reference, pending, flag, exact, similarity, dates, growth, rival>>
vars == <<facts, step, forward, backward, decision>>
Init ==
  /\ scope \in {"same", "otherAccount", "synthetic", "self"}
  /\ reference \in {"none", "id", "bank", "both", "conflict"}
  /\ pending \in {"posted", "named", "unlinked", "wrongId"}
  /\ flag \in BOOLEAN /\ exact \in BOOLEAN
  /\ similarity \in {599, 600}
  /\ dates \in {<<3,3>>, <<3,4>>, <<4,3>>}
  /\ growth \in {0, 25, 26}
  /\ rival \in {"weaker", "equal"}
  /\ step = "start" /\ forward = <<>> /\ backward = <<>> /\ decision = "none"

First == [id |-> 1, account |-> 1, synthetic |-> FALSE, flagged |-> flag]
Second == [id |-> IF scope = "self" THEN 1 ELSE 2,
           account |-> IF scope = "otherAccount" THEN 2 ELSE 1,
           synthetic |-> scope = "synthetic", flagged |-> FALSE]

Tier(a,b,fuzzy) ==
  IF a.id = b.id \/ a.account # b.account \/ a.synthetic \/ b.synthetic THEN "refusal"
  ELSE IF reference \in {"id", "both"} THEN "1"
  ELSE IF reference = "bank" THEN "1.5"
  ELSE IF pending # "posted" THEN
    IF reference = "conflict" THEN "refusal"
    ELSE IF pending = "named" THEN "2"
    ELSE IF pending = "unlinked" /\ dates[2] <= Window /\ growth <= MaxTip /\ fuzzy
         THEN "2b" ELSE "refusal"
  ELSE IF growth # 0 \/ dates[1] > Window THEN "refusal"
  ELSE IF a.flagged \/ b.flagged THEN "3"
  ELSE IF reference = "conflict" THEN "refusal"
  ELSE IF exact THEN "4"
  ELSE IF fuzzy THEN "5" ELSE "refusal"

Review == {"3", "4", "5"}
Identity == {"1", "1.5"}
Carry == {"2", "2b"}
Result(a,b,fuzzy) ==
  LET t == Tier(a,b,fuzzy)
      key == IF a.id < b.id THEN <<a.id,b.id>> ELSE <<b.id,a.id>>
  IN [tier |-> t, pair |-> IF t \in Review THEN key ELSE <<>>,
      score |-> IF t = "5" THEN similarity ELSE IF t \in Review THEN 1000 ELSE 0]

Score ==
  /\ step = "start"
  /\ LET accepted == similarity >= Floor
     IN /\ forward' = Result(First,Second,accepted)
        /\ backward' = Result(Second,First,accepted)
  /\ step' = "scored"
  /\ UNCHANGED <<facts, decision>>

Assign ==
  /\ step = "scored"
  /\ decision' = IF forward.tier \in Review THEN "proposal"
                 ELSE IF forward.tier \in Carry \/ (forward.tier \in Identity /\ pending # "posted")
                      THEN IF rival = "equal" \/ growth # 0 THEN "review" ELSE "link"
                 ELSE IF forward.tier \in Identity THEN "identity" ELSE "refusal"
  /\ step' = "done"
  /\ UNCHANGED <<facts, forward, backward>>

Next == Score \/ Assign \/ (step = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Isolation == (step # "start" /\ scope # "same") => forward.tier = "refusal"
Precedence == (step # "start" /\ scope = "same") =>
  /\ ((forward.tier = "1") = (reference \in {"id","both"}))
  /\ ((forward.tier = "1.5") = (reference = "bank"))
  /\ ((forward.tier = "2") = (reference = "none" /\ pending = "named"))
  /\ (forward.tier \in Review => pending = "posted")
ReviewFloor == step # "start" =>
  /\ (forward.tier \in {"5","2b"} => similarity >= 600)
  /\ (forward.tier \in Review => dates[1] <= 3 /\ growth = 0)
  /\ (forward.tier \in {"4","5"} => ~flag /\ reference # "conflict")
  /\ (forward.tier = "5" => ~exact)
  /\ (forward.tier = "2b" => pending = "unlinked" /\ dates[2] <= 3 /\ growth <= 25)
  /\ ((scope = "same" /\ reference = "none" /\ pending = "posted" /\ growth = 0 /\ dates[1] = 3)
      => forward.tier = (IF flag THEN "3" ELSE IF exact THEN "4" ELSE IF similarity = 600 THEN "5" ELSE "refusal"))
  /\ ((scope = "same" /\ reference = "none" /\ pending = "unlinked" /\ dates[2] = 3 /\ growth <= 25 /\ similarity = 600)
      => forward.tier = "2b")
Symmetry == step # "start" =>
  /\ forward = backward
  /\ (forward.tier \in Review => forward.pair = <<1,2>>)
Separation == step = "done" =>
  LET match == pending # "posted" /\ forward.tier \in (Identity \cup Carry)
  IN /\ ((decision = "proposal") = (forward.tier \in Review))
     /\ ((decision = "identity") = (forward.tier \in Identity /\ pending = "posted"))
     /\ ((decision = "link") = (match /\ growth = 0 /\ rival = "weaker"))
     /\ ((decision = "review") = (match /\ (growth # 0 \/ rival = "equal")))
     /\ ((decision = "refusal") = (forward.tier = "refusal"))
Completion == <>(step = "done")
====
