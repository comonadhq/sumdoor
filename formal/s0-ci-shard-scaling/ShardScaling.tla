---- MODULE ShardScaling ----
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS UnitShards, DbShards, StepLevel, StepLimit, WallLevel
Plan == [unit |-> UnitShards, db |-> DbShards]
Pools == DOMAIN Plan
FileCount(p) == Plan[p] + 2

VARIABLES flags, verdict, done, shards, step, wall, budget
vars == <<flags, verdict, done, shards, step, wall, budget>>

Init ==
  /\ flags \in [unit : 1..5, db : 1..9]
  /\ verdict = "pending"
  /\ step = 0 /\ wall = 0 /\ budget = "pending"
  /\ done = [p \in Pools |-> 0]
  /\ shards = [p \in Pools |-> [s \in 1..Plan[p] |-> <<>>]]

CheckCounts ==
  /\ verdict = "pending"
  /\ verdict' = IF flags = Plan THEN "accept" ELSE "reject"
  /\ UNCHANGED <<flags, done, shards, step, wall, budget>>

Targets(p) ==
  IF done[p] < Plan[p] THEN {done[p] + 1} ELSE 1..Plan[p]

Assign ==
  /\ verdict = "accept"
  /\ \E p \in Pools :
       /\ done[p] < FileCount(p)
       /\ \E s \in Targets(p) :
            /\ shards' = [shards EXCEPT ![p][s] = Append(@, done[p] + 1)]
            /\ done' = [done EXCEPT ![p] = @ + 1]
  /\ UNCHANGED <<flags, verdict, step, wall, budget>>

CheckBudget ==
  /\ verdict = "accept"
  /\ \A p \in Pools : done[p] = FileCount(p)
  /\ budget = "pending"
  /\ step' \in {90, 91, 125, 126}
  /\ wall' \in {115, 116}
  /\ budget' = IF step' > StepLimit THEN "fail"
               ELSE IF step' > StepLevel \/ wall' > WallLevel THEN "warn" ELSE "pass"
  /\ UNCHANGED <<flags, verdict, done, shards>>

Finished == verdict = "reject" \/ budget # "pending"
Next == CheckCounts \/ Assign \/ CheckBudget \/ (Finished /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

CountParity == verdict # "pending" => ((verdict = "accept") = (flags.unit = 4 /\ flags.db = 8))

InRange ==
  \A p \in Pools :
    /\ done[p] \in 0..FileCount(p)
    /\ DOMAIN shards[p] = 1..Plan[p]
    /\ \A s \in DOMAIN shards[p] : shards[p][s] \in Seq(1..FileCount(p))

Slots(p) == UNION {{<<s, i>> : i \in DOMAIN shards[p][s]} : s \in DOMAIN shards[p]}
Files(p) == {shards[p][slot[1]][slot[2]] : slot \in Slots(p)}

NoOmissions == \A p \in Pools : Files(p) = 1..done[p]
NoDuplicates == \A p \in Pools : Cardinality(Slots(p)) = Cardinality(Files(p))
BudgetBoundary ==
  budget # "pending" =>
    /\ (budget = "fail") = (step > 125)
    /\ (budget = "pass") = (step <= 90 /\ wall <= 115)
    /\ \A p \in Pools : Files(p) = 1..FileCount(p)
Completion == <>Finished
====
