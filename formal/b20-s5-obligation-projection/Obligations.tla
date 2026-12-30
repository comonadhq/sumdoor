------------------------- MODULE Obligations -------------------------
EXTENDS Naturals, FiniteSets

VARIABLES owner, transfer, available, sources, count, amount, status,
          committed, notices, stage, cash, spend, short

inputs == <<owner, transfer, available>>
evidence == <<sources, count, amount, status, committed, notices>>
display == <<cash, spend, short>>
vars == <<inputs, evidence, stage, display>>

Sources == {"history","hint","schedule"}
Open == {"expected","overdue","missed"}
Paid == {"paid","paid_different","late"}
Due == count = 1 /\ status \in Open
HasTarget == owner /\ (sources \ {"hint"}) # {}

Init ==
  /\ owner \in BOOLEAN /\ transfer \in BOOLEAN /\ available \in {1,2}
  /\ sources = {} /\ count = 0 /\ amount = 2 /\ status \in Open
  /\ committed = FALSE /\ notices = 0
  /\ stage = "read" /\ cash = 0 /\ spend = 0 /\ short = FALSE

Collect ==
  /\ \E source \in Sources :
       /\ sources' = sources \cup {source}
       /\ count' = IF owner /\ source # "hint" THEN 1 ELSE count
  /\ UNCHANGED <<amount, status, committed, notices>>

Edit ==
  /\ Due /\ amount' = 1
  /\ UNCHANGED <<sources, count, status, committed, notices>>

Skip ==
  /\ Due /\ status' = "skipped"
  /\ UNCHANGED <<sources, count, amount, committed, notices>>

Link ==
  /\ Due /\ status' \in Paid
  /\ committed' = TRUE
  /\ UNCHANGED <<sources, count, amount, notices>>

Unmatch ==
  /\ status \in Paid /\ status' = "overdue"
  /\ UNCHANGED <<sources, count, amount, committed, notices>>

Publish ==
  /\ committed
  /\ notices' = IF notices = 0 THEN notices + 1 ELSE notices
  /\ UNCHANGED <<sources, count, amount, status, committed>>

Project ==
  /\ stage = "read" /\ stage' = "shown"
  /\ cash' = IF Due THEN amount ELSE 0
  /\ spend' = IF transfer THEN 0 ELSE cash'
  /\ short' = (available < cash')
  /\ UNCHANGED <<inputs, evidence>>

Next ==
  \/ Project
  \/ /\ stage = "shown" /\ stage' = "read"
     /\ (Collect \/ Edit \/ Skip \/ Link \/ Unmatch \/ Publish)
     /\ UNCHANGED <<inputs, display>>

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ owner \in BOOLEAN /\ transfer \in BOOLEAN /\ available \in {1,2}
  /\ sources \subseteq Sources /\ count \in Nat /\ amount \in {1,2}
  /\ status \in Open \cup Paid \cup {"skipped"}
  /\ committed \in BOOLEAN /\ notices \in Nat /\ stage \in {"read","shown"}
  /\ cash \in 0..2 /\ spend \in 0..2 /\ short \in BOOLEAN
Isolation == ~owner => (count = 0 /\ cash = 0 /\ spend = 0 /\ ~committed)
OneDebit == count = (IF HasTarget THEN 1 ELSE 0)
Remaining ==
  stage = "shown" =>
    /\ cash = (IF HasTarget /\ status \in Open THEN amount ELSE 0)
    /\ spend = (IF transfer THEN 0 ELSE cash)
    /\ short = (cash > available)
OneEvent ==
  /\ notices <= 1
  /\ (notices = 1 => committed)
  /\ (status \in Paid => committed)
=====================================================================
