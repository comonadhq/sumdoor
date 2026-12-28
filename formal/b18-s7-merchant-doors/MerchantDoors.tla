---- MODULE MerchantDoors ----
EXTENDS Naturals, FiniteSets

VARIABLES principal, approved, consent, open, weekly, age,
          waiting, accepted, refused, template, listed, result, queue, changed

inputs == <<principal, approved, consent, open, weekly, age>>
calls == <<waiting, accepted, refused>>
output == <<template, listed, result, queue, changed>>
vars == <<inputs, calls, output>>
Requests == {1, 2}
Readers == {"owner", "other", "reader", "admin", "aal1"}
Writers == {"owner", "other", "writer", "admin", "aal1"}

Init ==
  /\ principal \in Readers \cup Writers \cup {"disabled", "oauth"}
  /\ approved \in BOOLEAN /\ consent \in BOOLEAN
  /\ open \in 9..11 /\ weekly \in 19..21 /\ age \in {29, 30}
  /\ waiting = Requests /\ accepted = {} /\ refused = {}
  /\ template = FALSE /\ listed = FALSE /\ result = "none"
  /\ queue = "none" /\ changed = FALSE

Submit ==
  /\ waiting # {}
  /\ \E request \in waiting :
       LET used == Cardinality(accepted)
           admit == principal \in Writers /\ consent /\ age >= 30
                    /\ open + used < 10 /\ weekly + used < 20
       IN /\ waiting' = waiting \ {request}
          /\ accepted' = IF admit THEN accepted \cup {request} ELSE accepted
          /\ refused' = IF admit THEN refused ELSE refused \cup {request}
  /\ UNCHANGED <<inputs, output>>

Discover ==
  /\ template' = (principal \in Readers)
  /\ listed' = (template' /\ approved)
  /\ UNCHANGED <<inputs, calls, result, queue, changed>>

Read ==
  /\ result' = IF principal \notin Readers \/ ~approved THEN "none"
               ELSE IF principal = "other" THEN "public" ELSE "own"
  /\ UNCHANGED <<inputs, calls, template, listed, queue, changed>>

Review ==
  /\ queue' = IF principal = "admin" THEN "grouped" ELSE "none"
  /\ changed' = (queue' = "grouped" /\ consent)
  /\ UNCHANGED <<inputs, calls, template, listed, result>>

Next == Submit \/ Discover \/ Read \/ Review
Spec == Init /\ [][Next]_vars

Quota == /\ accepted \cap refused = {} /\ accepted \cup refused \cup waiting = Requests
         /\ (accepted # {} => (open = 9 /\ weekly = 19 /\ age = 30 /\ consent /\ principal \in Writers))
         /\ Cardinality(accepted) <= 1
         /\ ((waiting = {} /\ open = 9 /\ weekly = 19 /\ age = 30 /\ consent /\ principal \in Writers)
             => Cardinality(accepted) = 1)
Scoped == (template \/ listed \/ result # "none") => principal \in Readers
Private == /\ (listed \/ result # "none" => approved)
           /\ (result = "own" => principal # "other")
Governance == /\ (queue # "none" => principal = "admin" /\ queue = "grouped")
              /\ (changed => consent /\ principal = "admin")
====
