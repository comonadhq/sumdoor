---- MODULE SankeyBalance ----
EXTENDS Integers, FiniteSets

VARIABLES done, supply, demand, edges
vars == <<done, supply, demand, edges>>
Init == done = FALSE /\ supply = <<>> /\ demand = <<>> /\ edges = {}

Pos(n) == IF n > 0 THEN n ELSE 0
Min(a,b) == IF a < b THEN a ELSE b
Max(a,b) == IF a > b THEN a ELSE b
Edge(a,b,n) == [src |-> a, dst |-> b, width |-> n]
Column(v) == CASE v \in 1..3 -> 1 [] v \in 4..7 -> 2 [] v \in 8..9 -> 3 [] OTHER -> 4

Balance(income, spend, refund, saving, top) ==
  LET expense == Pos(spend - refund)
      source == Pos(income) + Pos(refund - spend) + Pos(-saving)
      cost == expense + Pos(saving) + Pos(-income)
      deficit == Pos(cost - source)
      kept == Pos(source - cost)
      left == <<0,Pos(income),Pos(income)+Pos(refund-spend),source+deficit>>
      right == <<0,expense,expense+Pos(saving),cost,cost+kept>>
      share(i,j) == Pos(Min(left[i+1],right[j+1]) - Max(left[i],right[j]))
      bands == {Edge(i,j+3,share(i,j)) : i \in 1..3, j \in 1..4}
      detail == {Edge(4,8,expense), Edge(5,9,Pos(saving)),
                 Edge(8,10,Min(expense,top)), Edge(8,11,expense-Min(expense,top))}
  IN /\ done' = TRUE
     /\ supply' = <<Pos(income),Pos(refund-spend),Pos(-saving)+deficit>>
     /\ demand' = <<expense,Pos(saving),Pos(-income),kept>>
     /\ edges' = {e \in bands \cup detail : e.width # 0}

Next == \/ ~done /\ \E i \in -1..2, s,r \in 0..3, a \in -2..2, t \in 0..3 : Balance(i,s,r,a,t)
        \/ done /\ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SumSources == supply[1]+supply[2]+supply[3]
SumSinks == demand[1]+demand[2]+demand[3]+demand[4]
GlobalBalance == done => SumSources = SumSinks

RECURSIVE Width(_)
Width(es) == IF es = {} THEN 0 ELSE
  LET e == CHOOSE x \in es : TRUE IN e.width + Width(es \ {e})
In(v) == Width({e \in edges : e.dst = v})
Out(v) == Width({e \in edges : e.src = v})
Conservation == done =>
  /\ \A i \in 1..3 : Out(i) = supply[i]
  /\ \A j \in 1..4 : In(j+3) = demand[j]
  /\ \A v \in {4,5,8} : In(v) = Out(v)
  /\ In(6)+In(7)+In(9)+In(10)+In(11) = SumSinks
PositiveWidths == \A e \in edges : e.width > 0
Acyclic == \A e \in edges : Column(e.src) + 1 = Column(e.dst)
====
