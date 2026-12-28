---- MODULE Reservation ----
EXTENDS Naturals, FiniteSets, Sequences

Spaces == {1, 2}
Slugs == 1..3
Initial == <<1, 0>>
VARIABLES current, reserved, retired, history, stage, candidate, attempts, events
vars == <<current, reserved, retired, history, stage, candidate, attempts, events>>
durable == <<current, reserved, retired, history, events>>
Active == {current[p] : p \in Spaces} \ {0}
Held == {p \in Spaces : stage[p] = "held"}
Finished == {"committed", "rollback", "23505", "erased"}

Init ==
  /\ current = Initial /\ reserved = {1} /\ history = <<1>>
  /\ retired = {} /\ events = {}
  /\ stage = [p \in Spaces |-> "ready"]
  /\ candidate = [p \in Spaces |-> 0]
  /\ attempts = [p \in Spaces |-> 0]

Draw(p, s) ==
  /\ stage[p] = "ready"
  /\ candidate' = [candidate EXCEPT ![p] = s]
  /\ attempts' = [attempts EXCEPT ![p] = @ + 1]
  /\ stage' = [stage EXCEPT ![p] = "drawn"]
  /\ UNCHANGED durable

Reserve(p) ==
  /\ stage[p] = "drawn"
  /\ candidate[p] \notin reserved
  /\ candidate[p] \notin {candidate[q] : q \in Held}
  /\ stage' = [stage EXCEPT ![p] = "held"]
  /\ UNCHANGED <<durable, candidate, attempts>>

Conflict(p) ==
  /\ stage[p] = "drawn" /\ candidate[p] \in reserved
  /\ stage' = [stage EXCEPT ![p] = IF attempts[p] = 3 THEN "23505" ELSE "ready"]
  /\ UNCHANGED <<durable, candidate, attempts>>

Event(p, t) ==
  IF Initial[p] = 0
  THEN [key |-> <<p>>, payload |-> <<>>]
  ELSE [key |-> <<p, t>>, payload |-> [rotatedAt |-> t]]

Commit(p) ==
  /\ p \in Held
  /\ current' = [current EXCEPT ![p] = candidate[p]]
  /\ reserved' = reserved \cup {candidate[p]}
  /\ retired' = retired \cup ({current[p]} \ {0})
  /\ history' = Append(history, candidate[p])
  /\ events' = events \cup {Event(p, Len(history))}
  /\ stage' = [stage EXCEPT ![p] = "committed"]
  /\ UNCHANGED <<candidate, attempts>>

Rollback(p) ==
  /\ p \in Held
  /\ stage' = [stage EXCEPT ![p] = "rollback"]
  /\ UNCHANGED <<durable, candidate, attempts>>

Erase(p) ==
  /\ stage[p] \in Finished /\ current[p] # 0
  /\ retired' = retired \cup {current[p]}
  /\ current' = [current EXCEPT ![p] = 0]
  /\ stage' = [stage EXCEPT ![p] = "erased"]
  /\ UNCHANGED <<reserved, history, events, candidate, attempts>>

Next ==
  \/ \E p \in Spaces :
       (\E s \in Slugs : Draw(p, s)) \/ Reserve(p) \/ Conflict(p)
       \/ Commit(p) \/ Rollback(p) \/ Erase(p)
  \/ (\A p \in Spaces : stage[p] \in Finished) /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

Exclusive ==
  /\ \A p \in Held : candidate[p] \notin reserved
  /\ Cardinality(Held) = Cardinality({candidate[p] : p \in Held})

Permanent ==
  /\ reserved = {history[i] : i \in 1..Len(history)}
  /\ Cardinality(reserved) = Len(history)
  /\ reserved = Active \cup retired /\ Active \cap retired = {}

Atomic ==
  /\ Len(history) = Cardinality(events) + 1
  /\ \A p \in Spaces :
       CASE stage[p] = "committed" -> current[p] = candidate[p]
         [] stage[p] = "erased" -> current[p] = 0
         [] OTHER -> current[p] = Initial[p]

Bounded ==
  \A p \in Spaces :
    /\ attempts[p] \in 0..3
    /\ stage[p] = "ready" => attempts[p] < 3
    /\ stage[p] = "23505" => attempts[p] = 3 /\ candidate[p] \in reserved

PrivateEvents ==
  \A e \in events :
    /\ DOMAIN e = {"key", "payload"}
    /\ IF e.key[1] = 2
       THEN e.key = <<2>> /\ DOMAIN e.payload = {}
       ELSE /\ DOMAIN e.payload = {"rotatedAt"}
            /\ e.key = <<1, e.payload.rotatedAt>>
            /\ e.payload.rotatedAt \in 1..2
====
