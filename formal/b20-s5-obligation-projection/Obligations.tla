------------------------- MODULE Obligations -------------------------
EXTENDS Naturals, FiniteSets

VARIABLES owner, transfer, current, available, sources, count, amount, status,
          committed, notices, stage, cash, spend, short, matured,
          anchors, rule, monthEnd, dueDays

inputs == <<owner, transfer, current, available, anchors>>
evidence == <<sources, count, amount, status, committed, notices>>
calendar == <<rule, monthEnd>>
display == <<cash, spend, short, dueDays>>
vars == <<inputs, evidence, calendar, matured, stage, display>>

Sources == {"history","hint","schedule"}
Open == {"expected","overdue","missed"}
Paid == {"paid","paid_different","late"}
Due == count = 1 /\ status \in Open
HasTarget == owner /\ (sources \ {"hint"}) # {}
Rules == {{1}, {31}, {15,31}}
Dates(days, last) == {IF day > last THEN last ELSE day : day \in days}

Init ==
  /\ owner \in BOOLEAN /\ transfer \in BOOLEAN /\ available \in {1,2}
  /\ current \in BOOLEAN /\ anchors \in Rules /\ rule = anchors
  /\ monthEnd = 28 /\ dueDays = {} /\ matured = FALSE
  /\ sources = {} /\ count = 0 /\ amount = 2 /\ status \in Open
  /\ committed = FALSE /\ notices = 0
  /\ stage = "read" /\ cash = 0 /\ spend = 0 /\ short = FALSE

Collect ==
  /\ \E source \in Sources :
       /\ sources' = sources \cup {source}
       /\ count' = IF owner /\ source # "hint" THEN 1 ELSE count
  /\ UNCHANGED <<amount, status, committed, notices>>

Advance ==
  /\ monthEnd' = IF monthEnd = 28 THEN 31 ELSE 28
  /\ rule' = rule
  /\ UNCHANGED <<evidence, matured>>

Mature ==
  /\ owner /\ status \in Open
  /\ sources' = sources \cup {"history"} /\ count' = 1
  /\ matured' = TRUE /\ status' = "paid" /\ committed' = TRUE
  /\ UNCHANGED <<amount, notices, calendar>>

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
  /\ ~matured /\ status \in Paid /\ status' = "overdue"
  /\ UNCHANGED <<sources, count, amount, committed, notices>>

Publish ==
  /\ committed
  /\ notices' = IF notices = 0 THEN notices + 1 ELSE notices
  /\ UNCHANGED <<sources, count, amount, status, committed>>

Project ==
  /\ stage = "read" /\ stage' = "shown"
  /\ dueDays' = IF owner /\ "history" \in sources THEN Dates(rule, monthEnd) ELSE {}
  /\ cash' = IF Due THEN amount ELSE 0
  /\ spend' = IF transfer THEN 0 ELSE cash'
  /\ short' = (current /\ available < cash')
  /\ UNCHANGED <<inputs, evidence, calendar, matured>>

Next ==
  \/ Project
  \/ /\ stage = "shown" /\ stage' = "read"
     /\ (\/ Advance
         \/ Mature
         \/ /\ (Collect \/ Edit \/ Skip \/ Link \/ Unmatch \/ Publish)
            /\ UNCHANGED <<calendar, matured>>)
     /\ UNCHANGED <<inputs, display>>

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ owner \in BOOLEAN /\ transfer \in BOOLEAN /\ available \in {1,2}
  /\ current \in BOOLEAN /\ anchors \in Rules /\ rule \subseteq 1..31
  /\ monthEnd \in {28,31} /\ dueDays \subseteq 1..31 /\ matured \in BOOLEAN
  /\ sources \subseteq Sources /\ count \in Nat /\ amount \in {1,2}
  /\ status \in Open \cup Paid \cup {"skipped"}
  /\ committed \in BOOLEAN /\ notices \in Nat /\ stage \in {"read","shown"}
  /\ cash \in 0..2 /\ spend \in 0..2 /\ short \in BOOLEAN
Isolation == ~owner => (count = 0 /\ cash = 0 /\ spend = 0 /\ ~committed /\ dueDays = {})
OneDebit == count = (IF HasTarget THEN 1 ELSE 0)
KeepAnchors ==
  stage = "shown" /\ owner /\ "history" \in sources =>
    dueDays = Dates(anchors, monthEnd)
PaidAtMaturity ==
  matured => (committed /\ status \in Paid /\ (stage = "shown" => cash = 0))
Remaining ==
  stage = "shown" =>
    /\ cash = (IF HasTarget /\ status \in Open THEN amount ELSE 0)
    /\ spend = (IF transfer THEN 0 ELSE cash)
    /\ short = (current /\ cash > available)
OneEvent ==
  /\ notices <= 1
  /\ (notices = 1 => committed)
  /\ (status \in Paid => committed)
=====================================================================
