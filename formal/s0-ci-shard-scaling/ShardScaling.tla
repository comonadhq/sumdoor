---- MODULE ShardScaling ----
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS UnitShards, DbShards
Plan == [unit |-> UnitShards, db |-> DbShards]
Pools == DOMAIN Plan
FileCount(p) == Plan[p] + 2

VARIABLES flags, verdict, done, shards
vars == <<flags, verdict, done, shards>>

Init ==
  /\ flags \in [unit : 1..5, db : 1..7]
  /\ verdict = "pending"
  /\ done = [p \in Pools |-> 0]
  /\ shards = [p \in Pools |-> [s \in 1..Plan[p] |-> <<>>]]

CheckCounts ==
  /\ verdict = "pending"
  /\ verdict' = IF flags.unit = 4 /\ flags.db = 6 THEN "accept" ELSE "reject"
  /\ UNCHANGED <<flags, done, shards>>

Targets(p) ==
  IF done[p] < Plan[p] THEN {done[p] + 1} ELSE 1..Plan[p]

Assign ==
  /\ verdict = "accept"
  /\ \E p \in Pools :
       /\ done[p] < FileCount(p)
       /\ \E s \in Targets(p) :
            /\ shards' = [shards EXCEPT ![p][s] = Append(@, done[p] + 1)]
            /\ done' = [done EXCEPT ![p] = @ + 1]
  /\ UNCHANGED <<flags, verdict>>

Finished ==
  \/ verdict = "reject"
  \/ verdict = "accept" /\ \A p \in Pools : done[p] = FileCount(p)

Next == CheckCounts \/ Assign \/ (Finished /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

CountParity == verdict # "pending" => ((verdict = "accept") = (flags = Plan))

InRange ==
  \A p \in Pools :
    /\ done[p] \in 0..FileCount(p)
    /\ DOMAIN shards[p] = 1..Plan[p]
    /\ \A s \in DOMAIN shards[p] : shards[p][s] \in Seq(1..FileCount(p))

Slots(p) == UNION {{<<s, i>> : i \in DOMAIN shards[p][s]} : s \in DOMAIN shards[p]}
Files(p) == {shards[p][slot[1]][slot[2]] : slot \in Slots(p)}

NoOmissions == \A p \in Pools : Files(p) = 1..done[p]
NoDuplicates == \A p \in Pools : Cardinality(Slots(p)) = Cardinality(Files(p))
Completion == <>Finished
====
