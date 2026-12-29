---- MODULE Inbox ----
EXTENDS Naturals, FiniteSets

Spaces == 1..2
Deliveries == 1..4
Transactions == 1..3
Space == <<1, 1, 1, 2>>
Original == <<1, 2, 1, 1>>
Message == <<1, 1, 2, 3>>
Owner == <<1, 1, 2>>
Key(d) == <<Space[d], Original[d]>>

VARIABLES rows, result, links, proposals, operation, undo, reader, visible
vars == <<rows, result, links, proposals, operation, undo, reader, visible>>

Init ==
  /\ rows = {} /\ result = [d \in Deliveries |-> 0]
  /\ links = {} /\ proposals = {}
  /\ operation = "init" /\ undo = FALSE
  /\ reader = 1 /\ visible = {}

Receive(d) ==
  /\ LET found == {r \in rows : Key(r) = Key(d)}
         winner == IF found = {} THEN d ELSE CHOOSE r \in found : TRUE
     IN /\ rows' = rows \cup {winner}
        /\ result' = [result EXCEPT ![d] = winner]
  /\ UNCHANGED <<links, proposals, operation, undo, reader, visible>>

Read(s) ==
  /\ reader' = s
  /\ visible' = {r \in rows : Space[r] = s}
  /\ UNCHANGED <<rows, result, links, proposals, operation, undo>>

Propose(r,t) ==
  /\ Space[r] = Owner[t]
  /\ ~(\E p \in proposals : p[2] = t)
  /\ proposals' = proposals \cup {<<r,t>>}
  /\ UNCHANGED <<rows, result, links, operation, undo, reader, visible>>

Decide(p) ==
  /\ proposals' = proposals \ {p}
  /\ UNCHANGED <<rows, result, links, operation, undo, reader, visible>>

Link(r,t) ==
  /\ Space[r] = Owner[t]
  /\ ~(\E p \in links : p[1] = r)
  /\ links' = links \cup {<<r,t>>}
  /\ operation' = "link" /\ undo' = FALSE
  /\ UNCHANGED <<rows, result, proposals, reader, visible>>

Unlink(r,t) ==
  /\ <<r,t>> \in links
  /\ links' = links \ {<<r,t>>}
  /\ operation' = "unlink" /\ undo' = FALSE
  /\ UNCHANGED <<rows, result, proposals, reader, visible>>

Manual ==
  /\ operation' = "manual" /\ undo' = TRUE
  /\ UNCHANGED <<rows, result, links, proposals, reader, visible>>

Next ==
  \/ \E d \in Deliveries : Receive(d)
  \/ \E s \in Spaces : Read(s)
  \/ \E r \in rows, t \in Transactions : Propose(r,t) \/ Link(r,t) \/ Unlink(r,t)
  \/ \E p \in proposals : Decide(p)
  \/ Manual

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ rows \subseteq Deliveries /\ result \in [Deliveries -> 0..4]
  /\ links \subseteq (rows \X Transactions) /\ proposals \subseteq (rows \X Transactions)
  /\ operation \in {"init","manual","link","unlink"} /\ undo \in BOOLEAN
  /\ reader \in Spaces /\ visible \subseteq rows

StableIdentity ==
  /\ \A d \in Deliveries : result[d] # 0 =>
       (result[d] \in rows /\ Key(result[d]) = Key(d))
  /\ \A r \in rows : result[r] = r
  /\ Cardinality(rows) = Cardinality({Key(r) : r \in rows})

SameSpace ==
  /\ \A r \in visible : Space[r] = reader
  /\ \A p \in (links \cup proposals) : Space[p[1]] = Owner[p[2]]

SingleLink ==
  /\ Cardinality(links) = Cardinality({p[1] : p \in links})
  /\ Cardinality(proposals) = Cardinality({p[2] : p \in proposals})

ManualUndo == undo = (operation = "manual")
====
