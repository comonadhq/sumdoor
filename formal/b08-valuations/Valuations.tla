---- MODULE Valuations ----
EXTENDS Integers

Days == 1..2
Values == 1..2
None == 0
MaxWrites == 3

Undos == [day : Days, before : Values \cup {None}, after : Values, otherDays : BOOLEAN]

VARIABLES
  stored,
  current,
  start,
  earliest,
  undos,
  anchorLost,
  writes,
  commits,
  pending,
  audits

vars == <<stored, current, start, earliest, undos, anchorLost, writes, commits, pending, audits>>

Earlier(a, b) == IF a = None \/ b < a THEN b ELSE a

Held(s) == {d \in Days : s[d] # None}

Latest(s) == CHOOSE d \in Held(s) : \A e \in Held(s) : e <= d

Settled(s, else) == IF Held(s) = {} THEN else ELSE s[Latest(s)]

Init ==
  /\ stored = [d \in Days |-> None]
  /\ current = None
  /\ start = None
  /\ earliest = None
  /\ undos = {}
  /\ anchorLost = FALSE
  /\ writes = 0
  /\ commits = 0
  /\ pending = 0
  /\ audits = 0

SetValuation(d, v) ==
  /\ writes < MaxWrites
  /\ writes' = writes + 1
  /\ stored' = [stored EXCEPT ![d] = v]
  /\ current' = Settled(stored', current)
  /\ start' = Earlier(start, d)
  /\ earliest' = IF earliest = None \/ d < earliest THEN d ELSE earliest
  /\ undos' = undos \cup
       {[day |-> d, before |-> stored[d], after |-> v, otherDays |-> Held(stored) \ {d} # {}]}
  /\ commits' = commits + 1
  /\ pending' = pending + 1
  /\ UNCHANGED <<anchorLost, audits>>

RevertValuation(u) ==
  /\ stored[u.day] = u.after
  /\ u.before = None /\ u.otherDays => Held(stored) \ {u.day} # {}
  /\ stored' = [stored EXCEPT ![u.day] = u.before]
  /\ current' = Settled(stored', None)
  /\ undos' = undos \ {u}
  /\ anchorLost' = (anchorLost \/ (u.otherDays /\ Held(stored') = {}))
  /\ UNCHANGED <<start, earliest, writes, commits, pending, audits>>

EmitActivity ==
  /\ pending > 0
  /\ pending' = pending - 1
  /\ audits' = audits + 1
  /\ UNCHANGED <<stored, current, start, earliest, undos, anchorLost, writes, commits>>

Rest ==
  UNCHANGED vars

Next ==
  \/ \E d \in Days, v \in Values : SetValuation(d, v)
  \/ \E u \in undos : RevertValuation(u)
  \/ EmitActivity
  \/ Rest

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stored \in [Days -> Values \cup {None}]
  /\ current \in Values \cup {None}
  /\ start \in Days \cup {None}
  /\ earliest \in Days \cup {None}
  /\ undos \subseteq Undos
  /\ anchorLost \in BOOLEAN
  /\ writes \in 0..MaxWrites
  /\ commits \in 0..MaxWrites
  /\ pending \in 0..MaxWrites
  /\ audits \in 0..MaxWrites

HistoryMovesEarlierOnly ==
  start = earliest

CurrentFollowsLatest ==
  Held(stored) # {} => current = stored[Latest(stored)]

UndoKeepsAnAnchor ==
  ~anchorLost

EachWriteIsAudited ==
  audits + pending = commits

====
