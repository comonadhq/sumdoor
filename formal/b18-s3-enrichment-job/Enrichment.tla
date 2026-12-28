---- MODULE Enrichment ----
EXTENDS Naturals, FiniteSets

Rows == 1..2
VARIABLES enabled, own, locked, prior, answers, step, matched, writes, audits
inputs == <<enabled, own, locked, prior, answers>>
vars == <<inputs, step, matched, writes, audits>>
Empty == [id \in Rows |-> 0]
Eligible == IF enabled /\ own THEN Rows \ (locked \cup prior) ELSE {}
Hits(id) == {n \in DOMAIN answers : answers[n] = id}

Init ==
  /\ enabled \in BOOLEAN /\ own \in BOOLEAN
  /\ locked \in SUBSET Rows /\ prior \in SUBSET Rows
  /\ answers \in [1..2 -> 0..3]
  /\ step = 0 /\ matched = Empty /\ writes = Empty /\ audits = 0

Match ==
  /\ step = 0
  /\ matched' = [id \in Rows |->
       IF id \in Eligible /\ Cardinality(Hits(id)) = 1
       THEN CHOOSE n \in Hits(id) : TRUE ELSE 0]
  /\ step' = 1
  /\ UNCHANGED <<inputs, writes, audits>>

Commit ==
  /\ step \in 1..2
  /\ LET todo == {id \in Eligible : writes[id] = 0}
     IN /\ writes' = [id \in Rows |-> IF id \in todo THEN writes[id] + 1 ELSE writes[id]]
        /\ audits' = IF todo = {} THEN audits ELSE audits + 1
  /\ step' = step + 1
  /\ UNCHANGED <<inputs, matched>>

Next == Match \/ Commit \/ (step = 3 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

MatchedById == step > 0 => \A id \in Rows :
  IF matched[id] = 0 THEN id \notin Eligible \/ Cardinality(Hits(id)) # 1
  ELSE Hits(id) = {matched[id]}
Protected == \A id \in locked \cup prior : writes[id] = 0
Scoped == (~enabled \/ ~own) => (writes = Empty /\ matched = Empty /\ audits = 0)
Complete == step >= 2 /\ enabled /\ own =>
  \A id \in Rows \ (locked \cup prior) : writes[id] = 1
SingleAudit == audits = (IF writes = Empty THEN 0 ELSE 1)
====
