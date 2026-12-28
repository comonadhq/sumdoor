---- MODULE Outbox ----
EXTENDS Naturals, FiniteSets

Notices == {1, 2, 3}
Owner(n) == IF n = 3 THEN "B" ELSE "A"
Channels(n) == IF n = 2 THEN {"email", "push"} ELSE {"email"}
Pairs == Notices \X {"email", "push"}
Eligible(ns) == {p \in Pairs : p[1] \in ns /\ p[2] \in Channels(p[1])}
SameGroup(p, q) == Owner(p[1]) = Owner(q[1]) /\ p[2] = q[2]

VARIABLES audit, committed, dispatched, expired, deliveries, open, parent, finished
vars == <<audit, committed, dispatched, expired, deliveries, open, parent, finished>>

Init ==
  /\ audit = {}
  /\ committed = {}
  /\ dispatched = {}
  /\ expired = {}
  /\ deliveries = {}
  /\ open = {}
  /\ parent = [p \in Pairs |-> p]
  /\ finished = [p \in Pairs |-> 0]

Record(n) ==
  /\ n \notin audit
  /\ audit' = audit \cup {n}
  /\ UNCHANGED <<committed, dispatched, expired, deliveries, open, parent, finished>>

Leaders(p) == {q \in open : SameGroup(p, q)}
Enqueue(n) ==
  LET add == Eligible({n})
      leads == {p \in add : Leaders(p) = {}}
      follows == add \ leads
  IN
  /\ n \in audit \ committed
  /\ committed' = committed \cup {n}
  /\ deliveries' = deliveries \cup add
  /\ open' = open \cup leads
  /\ parent' = [p \in Pairs |-> IF p \in follows THEN CHOOSE q \in Leaders(p) : TRUE ELSE parent[p]]
  /\ finished' = [p \in Pairs |-> IF p \in follows THEN 1 ELSE finished[p]]
  /\ UNCHANGED <<audit, dispatched, expired>>

Dispatch(n) ==
  /\ n \in committed \ dispatched
  /\ dispatched' = dispatched \cup {n}
  /\ UNCHANGED <<audit, committed, expired, deliveries, open, parent, finished>>

Freeze(p) ==
  /\ p \in open
  /\ open' = open \ {p}
  /\ UNCHANGED <<audit, committed, dispatched, expired, deliveries, parent, finished>>

Finish(p) ==
  /\ p \in deliveries \ open /\ finished[p] = 0
  /\ finished' = [finished EXCEPT ![p] = 2]
  /\ UNCHANGED <<audit, committed, dispatched, expired, deliveries, open, parent>>

Expire(n) ==
  /\ n \in committed \ expired
  /\ \A p \in Eligible({n}) : finished[p] # 0
  /\ expired' = expired \cup {n}
  /\ UNCHANGED <<audit, committed, dispatched, deliveries, open, parent, finished>>

Next ==
  \/ expired = Notices /\ dispatched = Notices /\ UNCHANGED vars
  \/ \E n \in Notices : Record(n) \/ Enqueue(n) \/ Dispatch(n) \/ Expire(n)
  \/ \E p \in Pairs : Freeze(p) \/ Finish(p)

AtomicNotice == committed \subseteq audit /\ deliveries = Eligible(committed)
CommitOrder == dispatched \subseteq committed
SingleLeader == \A p \in deliveries : Cardinality(Leaders(p)) <= 1
SpaceChannel == \A p \in deliveries :
  parent[p] \in deliveries /\ SameGroup(p, parent[p]) /\ parent[parent[p]] = parent[p]
TerminalTime == \A p \in deliveries :
  /\ (p \in open => finished[p] = 0)
  /\ (p[1] \in expired => finished[p] # 0)
  /\ ((parent[p] # p) <=> (finished[p] = 1))

Spec == Init /\ [][Next]_vars
====
