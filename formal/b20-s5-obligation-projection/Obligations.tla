------------------------- MODULE Obligations -------------------------
EXTENDS Naturals, FiniteSets

VARIABLES owner, transfer, current, available, sources, count, amount, status,
          committed, notices, stage, cash, spend, short, link, checking, shallow,
          anchors, rule, monthEnd, dueDays

inputs == <<owner, transfer, current, available, anchors, checking>>
evidence == <<sources, count, amount, status, committed, notices>>
calendar == <<rule, monthEnd>>
display == <<cash, spend, short, dueDays, shallow>>
vars == <<inputs, evidence, calendar, link, stage, display>>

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
  /\ monthEnd = 28 /\ dueDays = {} /\ link = "none"
  /\ checking \in (IF current THEN {TRUE} ELSE BOOLEAN) /\ shallow = FALSE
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
  /\ link' = IF Due /\ link = "none" THEN "carried" ELSE link
  /\ UNCHANGED evidence

Settle ==
  /\ owner /\ status \in Open
  /\ sources' = sources \cup {"history"} /\ count' = 1
  /\ status' \in Paid /\ committed' = TRUE
  /\ UNCHANGED <<amount, notices, calendar>>

Mature ==
  /\ Settle
  /\ link' = "mature"

Confirmed ==
  /\ Settle
  /\ link' = "confirmed"

Backfill ==
  /\ Due /\ ~committed
  /\ sources' = sources \cup {"history"} /\ status' \in Paid /\ link' = "member"
  /\ UNCHANGED <<count, amount, notices, committed, calendar>>

Move ==
  /\ committed /\ status \in Paid /\ link' = "survivor"
  /\ status' \in Paid
  /\ UNCHANGED <<calendar, sources, count, amount, committed, notices>>

Edit ==
  /\ Due /\ amount' = 1
  /\ UNCHANGED <<sources, count, status, committed, notices>>

Skip ==
  /\ Due /\ status' = "skipped"
  /\ UNCHANGED <<sources, count, amount, committed, notices>>

Link ==
  /\ Due /\ status' \in Paid
  /\ committed' = TRUE /\ link' \in {"linked","future"}
  /\ UNCHANGED <<sources, count, amount, notices, calendar>>

Unmatch ==
  /\ status \in Paid /\ status' \in {"expected","overdue"}
  /\ link' \in (IF committed THEN {"removed","claimed"} ELSE {"removed"})
  /\ UNCHANGED <<sources, count, amount, committed, notices, calendar>>

Publish ==
  /\ committed
  /\ notices' = IF notices = 0 THEN notices + 1 ELSE notices
  /\ UNCHANGED <<sources, count, amount, status, committed>>

Project ==
  /\ stage = "read" /\ stage' = "shown"
  /\ dueDays' = IF owner /\ "history" \in sources THEN Dates(rule, monthEnd) ELSE {}
  /\ cash' = IF Due \/ link = "future" THEN amount ELSE 0
  /\ spend' = IF transfer THEN 0 ELSE cash'
  /\ short' = (current /\ available < cash')
  /\ shallow' = (owner /\ ~checking)
  /\ UNCHANGED <<inputs, evidence, calendar, link>>

Next ==
  \/ Project
  \/ /\ stage = "shown" /\ stage' = "read"
     /\ (\/ Advance
         \/ Mature \/ Confirmed \/ Backfill \/ Move \/ Link \/ Unmatch
         \/ /\ (Collect \/ Edit \/ Skip \/ Publish)
            /\ UNCHANGED <<calendar, link>>)
     /\ UNCHANGED <<inputs, display>>

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ owner \in BOOLEAN /\ transfer \in BOOLEAN /\ available \in {1,2}
  /\ current \in BOOLEAN /\ anchors \in Rules /\ rule \subseteq 1..31
  /\ monthEnd \in {28,31} /\ dueDays \subseteq 1..31
  /\ link \in {"none","carried","mature","confirmed","member","survivor","linked","future","removed","claimed"}
  /\ checking \in BOOLEAN /\ shallow \in BOOLEAN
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
  link \in {"mature","confirmed"} => (committed /\ status \in Paid /\ (stage = "shown" => cash = 0))
CanonicalPayment ==
  /\ (link = "carried" => (count = 1 /\ status \in Open \cup {"skipped"} /\ ~committed /\ notices = 0))
  /\ (link \in {"member","survivor","linked","future"} => status \in Paid)
  /\ (link = "member" => (~committed /\ notices = 0))
  /\ (link \in {"removed","claimed"} => status \in Open \cup {"skipped"})
  /\ (stage = "shown" /\ link \in {"removed","claimed"} /\ status # "skipped" => cash = amount)
HistoryCoverage ==
  stage = "shown" => (shallow = (owner /\ ~current /\ ~checking))
Remaining ==
  stage = "shown" =>
    /\ cash = (IF HasTarget /\ (status \in Open \/ link = "future") THEN amount ELSE 0)
    /\ spend = (IF transfer THEN 0 ELSE cash)
    /\ short = (current /\ cash > available)
OneEvent ==
  /\ notices <= 1
  /\ (notices = 1 => committed)
  /\ (status \in Paid => (committed \/ link = "member"))
=====================================================================
