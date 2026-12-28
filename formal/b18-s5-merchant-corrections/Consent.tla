---- MODULE Consent ----
EXTENDS Naturals, FiniteSets

VARIABLES owner, approved, consent, eligible, path, valid, written,
          protected, oldLock, stage, proposed, denied, pending,
          changed, locked, name, alias, touched, cleaned, logo
inputs == <<owner, approved, consent, eligible, path, valid, written,
            protected, oldLock>>
quota == <<proposed, denied, pending>>
correction == <<changed, locked, name, alias>>
storage == <<touched, cleaned, logo>>
vars == <<inputs, stage, quota, correction, storage>>
Calls == {1, 2}

Init ==
  /\ owner \in BOOLEAN /\ approved \in BOOLEAN
  /\ consent \in SUBSET Calls /\ eligible \in BOOLEAN
  /\ path \in {"direct", "own", "foreign"}
  /\ valid \in BOOLEAN /\ written \in BOOLEAN
  /\ protected \in BOOLEAN /\ oldLock \in BOOLEAN
  /\ stage = 0 /\ proposed = {} /\ denied = {} /\ pending = Calls
  /\ changed = FALSE /\ locked = oldLock /\ name = "before" /\ alias = FALSE
  /\ touched = FALSE /\ cleaned = FALSE /\ logo = "previous"

Assign ==
  /\ stage = 0 /\ stage' = 1
  /\ changed' = (owner /\ approved)
  /\ alias' = changed' /\ locked' = (oldLock \/ changed')
  /\ name' = IF changed' /\ ~protected THEN "match" ELSE name
  /\ UNCHANGED <<inputs, quota, storage>>

Undo ==
  /\ stage = 1 /\ stage' = 2
  /\ changed' = FALSE /\ alias' = FALSE /\ locked' = oldLock /\ name' = "before"
  /\ UNCHANGED <<inputs, quota, storage>>

Override ==
  /\ stage = 2 /\ stage' = 3
  /\ touched' = (owner /\ path = "own") /\ cleaned' = touched'
  /\ logo' = IF owner /\ approved /\ path # "foreign" /\ valid /\ written
              THEN "replacement" ELSE "previous"
  /\ UNCHANGED <<inputs, quota, correction>>

Submit ==
  /\ stage = 3 /\ pending # {}
  /\ \E i \in pending :
       LET admit == owner /\ eligible /\ i \in consent /\ proposed = {}
       IN /\ pending' = pending \ {i}
          /\ proposed' = IF admit THEN proposed \cup {i} ELSE proposed
          /\ denied' = IF admit THEN denied ELSE denied \cup {i}
          /\ name' = IF admit /\ ~protected THEN "proposal" ELSE name
  /\ UNCHANGED <<inputs, stage, changed, locked, alias, storage>>

Next == Assign \/ Undo \/ Override \/ Submit \/ (pending = {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Disclosed == proposed \subseteq consent /\ (proposed # {} => owner)
Quota == Cardinality(proposed) <= 1 /\ (proposed # {} => eligible)
         /\ proposed \cap denied = {} /\ proposed \cup denied \cup pending = Calls
Assignment == (changed = alias) /\ (changed => owner /\ approved /\ locked)
              /\ (stage >= 2 => ~changed /\ locked = oldLock)
Protected == (protected => name = "before") /\ (name = "proposal" => proposed # {})
             /\ (stage = 2 => name = "before")
Private == (touched => owner /\ path = "own") /\ (cleaned = touched)
           /\ (logo = "replacement" => owner /\ approved /\ valid /\ written /\ path # "foreign")
====
