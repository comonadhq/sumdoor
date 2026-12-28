---- MODULE TransferPairs ----
EXTENDS Naturals, FiniteSets

VARIABLES pairs, pointers, unavailable, fees, feeReal, open, refused
vars == <<pairs, pointers, unavailable, fees, feeReal, open, refused>>
Rows == {"debit", "credit", "secondDebit", "secondCredit", "foreign"}
Candidates == {"first", "second", "shared", "cross"}
Legs(p) ==
  CASE p = "first" -> {"debit", "credit"}
    [] p = "second" -> {"secondDebit", "secondCredit"}
    [] p = "shared" -> {"debit", "secondCredit"}
    [] p = "cross" -> {"debit", "foreign"}
Local == Candidates \ {"cross"}
Back(refs, p) == {r \in Rows : refs[r] = p}

Init ==
  /\ pairs = {} /\ pointers = [r \in Rows |-> "none"]
  /\ unavailable = {} /\ fees = {} /\ feeReal = TRUE
  /\ open = {} /\ refused = {}

Link(p, refs, charge) ==
  /\ p \in Local \ pairs
  /\ Legs(p) \cap unavailable = {}
  /\ \A r \in refs : pointers[r] = "none"
  /\ refs = Legs(p)
  /\ charge => (feeReal /\ fees = {})
  /\ pairs' = pairs \cup {p}
  /\ pointers' = [r \in Rows |-> IF r \in refs THEN p ELSE pointers[r]]
  /\ fees' = IF charge THEN fees \cup {p} ELSE fees
  /\ UNCHANGED <<unavailable, feeReal, open, refused>>

Unlink(p) ==
  /\ p \in pairs
  /\ pairs' = pairs \ {p}
  /\ pointers' = [r \in Rows |-> IF pointers[r] = p THEN "none" ELSE pointers[r]]
  /\ fees' = fees \ {p}
  /\ UNCHANGED <<unavailable, feeReal, open, refused>>

Invalidate(r) ==
  /\ pointers[r] = "none"
  /\ unavailable' = unavailable \cup {r}
  /\ UNCHANGED <<pairs, pointers, fees, feeReal, open, refused>>

RemoveFee ==
  /\ fees = {}
  /\ feeReal' = FALSE
  /\ UNCHANGED <<pairs, pointers, unavailable, fees, open, refused>>

Review(p) ==
  /\ p \in {"first", "cross"} \cap Local
  /\ IF p \in open
     THEN /\ open' = open \ {p} /\ refused' = refused \cup {p}
     ELSE /\ open' = open \cup {p} /\ UNCHANGED refused
  /\ UNCHANGED <<pairs, pointers, unavailable, fees, feeReal>>

Next ==
  \/ \E p \in Candidates :
       \/ \E refs \in {Legs(p), {}, {"debit"}, Legs(p) \cup {"secondCredit"}}, charge \in BOOLEAN :
            Link(p, refs, charge)
       \/ Unlink(p)
       \/ Review(p)
  \/ \E r \in Rows : Invalidate(r)
  \/ RemoveFee

Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ pairs \subseteq Candidates /\ pointers \in [Rows -> Candidates \cup {"none"}]
  /\ unavailable \subseteq Rows /\ fees \subseteq Candidates /\ feeReal \in BOOLEAN
  /\ open \subseteq Candidates /\ refused \subseteq Candidates
SameSpace == pairs \cup open \cup refused \subseteq Local
ExactLinks == \A p \in Candidates : Back(pointers, p) = IF p \in pairs THEN Legs(p) ELSE {}
CanonicalLegs == \A p \in pairs : Legs(p) \cap unavailable = {}
SingleFee == fees \subseteq pairs /\ Cardinality(fees) <= 1 /\ (fees # {} => feeReal)
====
