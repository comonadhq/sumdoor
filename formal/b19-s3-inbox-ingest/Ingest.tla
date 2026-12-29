---- MODULE Ingest ----
EXTENDS Naturals, FiniteSets

Attempts == 1..5
Allowed == {1, 2, 3}
Mail == {2, 3}
Docs == {1, 2}
Doc(a) == IF a = 3 THEN 2 ELSE 1
Key(a) == <<Doc(a), IF a = 1 THEN "upload" ELSE "delivery">>

VARIABLES checked, files, pending, first, email, worked, events
vars == <<checked, files, pending, first, email, worked, events>>
Rows == {d \in Docs : first[d] # 0}

Init ==
  /\ checked = {} /\ files = {} /\ pending = {}
  /\ first = [d \in Docs |-> 0]
  /\ email = {} /\ worked = {} /\ events = {}

Check(a) ==
  /\ a \in Allowed
  /\ checked' = checked \cup {a}
  /\ UNCHANGED <<files, pending, first, email, worked, events>>

Store(a) ==
  /\ a \in checked
  /\ Doc(a) \notin files
  /\ files' = files \cup {Doc(a)}
  /\ UNCHANGED <<checked, pending, first, email, worked, events>>

Fail(d) ==
  /\ d \in files \ Rows
  /\ pending' = pending \cup {d}
  /\ UNCHANGED <<checked, files, first, email, worked, events>>

Commit(a) ==
  LET d == Doc(a) IN
  /\ a \in checked
  /\ d \in files
  /\ first' = IF d \in Rows THEN first ELSE [first EXCEPT ![d] = a]
  /\ email' = IF a \in Mail THEN email \cup {d} ELSE email
  /\ events' = IF d \notin Rows \/ (a \in Mail /\ d \notin email)
               THEN events \cup {Key(a)} ELSE events
  /\ UNCHANGED <<checked, files, pending, worked>>

Work(d) ==
  /\ d \in Rows
  /\ worked' = worked \cup {<<d, first[d]>>}
  /\ UNCHANGED <<checked, files, pending, first, email, events>>

Compensate(d) ==
  /\ d \in pending
  /\ files' = IF d \in Rows THEN files ELSE files \ {d}
  /\ pending' = pending \ {d}
  /\ UNCHANGED <<checked, first, email, worked, events>>

Next ==
  \/ \E a \in Attempts : Check(a) \/ Store(a) \/ Commit(a)
  \/ \E d \in Docs : Fail(d) \/ Compensate(d) \/ Work(d)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ checked \subseteq Attempts
  /\ files \subseteq Docs /\ pending \subseteq Docs
  /\ first \in [Docs -> 0..5] /\ email \subseteq Docs
  /\ worked \subseteq (Docs \X Attempts)
  /\ events \subseteq (Docs \X {"upload", "delivery"})

CheckedFirst ==
  /\ checked \subseteq Allowed
  /\ files \subseteq {Doc(a) : a \in checked}
  /\ \A d \in Rows : first[d] \in checked /\ Doc(first[d]) = d

Durable ==
  /\ Rows \subseteq files
  /\ worked \subseteq {<<d, first[d]>> : d \in Rows}

Provenance ==
  /\ email \subseteq Rows
  /\ email \subseteq {Doc(a) : a \in (Mail \cap checked)}
  /\ \A d \in Rows : first[d] \in Mail => d \in email

DistinctEvents ==
  events = {Key(first[d]) : d \in Rows} \cup {<<d, "delivery">> : d \in email}
====
