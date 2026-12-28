---- MODULE TransferDedup ----
EXTENDS Integers, FiniteSets

Pairs == {<<1,3>>, <<1,4>>, <<2,3>>}
Competes(p,q) == p # q /\ (p[1] = q[1] \/ p[2] = q[2])
VARIABLES task, input, result
vars == <<task, input, result>>
Init == task = "ready" /\ input = 0 /\ result = 0

Rank(core, named, rejected) ==
  LET allowed == {p \in Pairs : core[p] > 0 /\ p \notin rejected}
      scores == [p \in Pairs |-> IF p \in named /\ core[p] < 89 THEN core[p] + 1 ELSE core[p]]
      best(p) == \A q \in allowed : Competes(p,q) => scores[p] > scores[q]
      linked == {p \in allowed : scores[p] >= 90 /\ best(p)}
  IN /\ task' = "rank"
     /\ input' = [score |-> core, names |-> named, refused |-> rejected]
     /\ result' = [auto |-> linked, suggested |-> allowed \ linked]

Convert(outflow, incoming, fee, rates, originals) ==
  LET delta == outflow - incoming
      gap == IF delta >= 0 THEN delta ELSE -delta
  IN /\ task' = "fx"
     /\ input' = [debit |-> outflow, credit |-> incoming, fee |-> fee,
                   rates |-> rates, originals |-> originals]
     /\ result' = [eligible |-> rates /\ (gap <= 100 \/ gap * 100 <= outflow * 3),
                    spread |-> IF rates /\ originals THEN delta - fee ELSE "absent"]

Review(flags, days, similarity) ==
  /\ task' = "review"
  /\ input' = [flags |-> flags, days |-> days, similarity |-> similarity]
  /\ result' = IF days > 3 \/ flags \cap {"synthetic", "dismissed", "changed", "foreign"} # {}
                THEN 0 ELSE IF "equal" \in flags THEN 4 ELSE IF similarity >= 60 THEN 5 ELSE 0

Next ==
  \/ /\ task = "ready"
     /\ \/ \E s \in [Pairs -> {0,80,89,90,100}], n,r \in SUBSET Pairs : Rank(s,n,r)
        \/ \E o \in {500,10000}, i \in {399,400,600,9699,9700,10300,10301},
              f \in {0,50}, r \in BOOLEAN, a \in BOOLEAN : Convert(o,i,f,r,a)
        \/ \E x \in SUBSET {"synthetic","dismissed","changed","foreign","equal"},
              d \in {0,3,4}, s \in {59,60,100} : Review(x,d,s)
  \/ task # "ready" /\ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Admissible == task = "rank" =>
  /\ result.auto \cup result.suggested = {p \in Pairs : input.score[p] # 0} \ input.refused
  /\ result.auto \cap result.suggested = {}
  /\ \A p \in result.auto : input.score[p] >= 90

UniqueBest == task = "rank" =>
  \A p \in result.auto : \A q \in Pairs \ input.refused :
    Competes(p,q) => input.score[q] < input.score[p]

BoundedCost == task = "fx" =>
  LET difference == input.debit - input.credit
      limit == IF input.debit = 500 THEN 100 ELSE 300
  IN /\ result.eligible = (input.rates /\ difference \in (-limit)..limit)
     /\ IF input.rates /\ input.originals
        THEN result.spread + input.fee + input.credit = input.debit
        ELSE result.spread = "absent"

DuplicateScope == task = "review" =>
  /\ result \in {0,4,5}
  /\ (result # 0 => input.flags \subseteq {"equal"} /\ input.days <= 3)
  /\ (result = 4 => "equal" \in input.flags)
  /\ (result = 5 => "equal" \notin input.flags /\ input.similarity >= 60)
  /\ (input.flags = {"equal"} /\ input.days <= 3 => result = 4)
  /\ (input.flags = {} /\ input.days <= 3 /\ input.similarity >= 60 => result = 5)
====
