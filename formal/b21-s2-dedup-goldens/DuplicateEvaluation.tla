---- MODULE DuplicateEvaluation ----
EXTENDS Naturals, FiniteSets

CONSTANT Floor
VARIABLES fault, prediction, extra, step, scores, reported, exit
inputs == <<fault, prediction, extra>>
vars == <<inputs, step, scores, reported, exit>>
Tiers == {4, 5}
Labels == {0, 4, 5}
Index == 1..3
Init ==
  /\ fault \in {"none", "unknown", "noNegative", "noExact", "noFuzzy",
                "duplicate", "unsafe", "invalidFloor"}
  /\ prediction \in [Index -> Labels]
  /\ extra \in [Tiers -> {0, 18, 19}]
  /\ step = "start" /\ scores = <<>> /\ reported = {} /\ exit = 2

Expected == CASE fault = "unknown" -> <<4,5,3>>
              [] fault = "noNegative" -> <<4,5,4>>
              [] fault = "noExact" -> <<5,5,0>>
              [] fault = "noFuzzy" -> <<4,4,0>>
              [] OTHER -> <<4,5,0>>
Ids == IF fault = "duplicate" THEN <<1,2,2>> ELSE <<1,2,3>>
Valid ==
  /\ {Expected[i] : i \in Index} = Labels
  /\ Cardinality({Ids[i] : i \in Index}) = Cardinality(Index)
  /\ fault \notin {"unsafe", "invalidFloor"}

Validate ==
  /\ step = "start"
  /\ step' = IF Valid THEN "ready" ELSE "done"
  /\ exit' = IF Valid THEN 2 ELSE 1
  /\ UNCHANGED <<inputs, scores, reported>>

Measure ==
  /\ step = "ready"
  /\ scores' = [t \in Tiers |->
       LET called == {i \in Index : prediction[i] = t}
           labelled == {i \in Index : Expected[i] = t}
           tp == extra[t] + Cardinality(called \cap labelled)
           fp == Cardinality(called \ labelled)
           fn == Cardinality(labelled \ called)
           precision == tp + fp > 0 /\ 100 * tp >= Floor * (tp + fp)
           recall == tp + fn > 0 /\ 100 * tp >= Floor * (tp + fn)
       IN [hits |-> tp, falsePositives |-> fp, misses |-> fn,
           passed |-> precision /\ recall]]
  /\ step' = "measured"
  /\ UNCHANGED <<inputs, reported, exit>>

Mismatches == {i \in Index : Expected[i] # prediction[i]}
Report ==
  /\ step = "measured"
  /\ reported' = {Ids[i] : i \in Mismatches}
  /\ exit' = IF scores[4].passed /\ scores[5].passed /\ reported' = {} THEN 0 ELSE 1
  /\ step' = "done"
  /\ UNCHANGED <<inputs, scores>>

Next == Validate \/ Measure \/ Report \/ (step = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

RejectInvalid == step # "start" =>
  IF fault = "none" THEN step \in {"ready", "measured", "done"}
  ELSE step = "done" /\ exit = 1 /\ scores = <<>> /\ reported = {}

IndependentFloors == step \in {"measured", "done"} /\ fault = "none" =>
  \A t \in Tiers :
    LET index == IF t = 4 THEN 1 ELSE 2
        missed == IF prediction[index] = t THEN 0 ELSE 1
        wrong == Cardinality({i \in Index : i # index /\ prediction[i] = t})
        hits == extra[t] + 1 - missed
    IN /\ scores[t].hits = hits
       /\ scores[t].falsePositives = wrong
       /\ scores[t].misses = missed
       /\ scores[t].passed = (hits > 0 /\ hits >= 19 * wrong /\ hits >= 19 * missed)

OnlyIds == step = "done" /\ fault = "none" =>
  /\ reported \subseteq Index
  /\ \A i \in Index : (i \in reported) = (prediction[i] # Expected[i])

ExitStatus == step = "done" /\ fault = "none" =>
  /\ ((exit = 0) = (Mismatches = {}))
  /\ (\E t \in Tiers : ~scores[t].passed) => exit = 1
Completion == <>(step = "done")
====
