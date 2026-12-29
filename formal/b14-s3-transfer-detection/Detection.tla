---- MODULE Detection ----
EXTENDS Naturals, FiniteSets

VARIABLES credit, linked, pointers, refused, removed, pending, balance, base, rate, spread, repeatWrite
vars == <<credit, linked, pointers, refused, removed, pending, balance, base, rate, spread, repeatWrite>>
Credits == {"mirror", "posted"}
Codes == {"GBP", "EUR"}
Legs == {"debit", credit}
NoSpread == <<"none", 0>>
Current == IF rate = 0 THEN NoSpread ELSE <<base, rate>>
Visible == IF removed THEN {credit} ELSE Legs
Spend == Visible \ pointers

Init ==
  /\ credit \in Credits
  /\ linked = FALSE /\ pointers = {} /\ refused = {}
  /\ removed = FALSE /\ pending = FALSE /\ balance = credit
  /\ base = "GBP" /\ rate = 1 /\ spread = NoSpread /\ repeatWrite = FALSE

Link ==
  /\ ~linked /\ ~removed /\ refused = {}
  /\ linked' = TRUE /\ pointers' = Legs
  /\ pending' = (pending \/ credit = "mirror")
  /\ spread' = Current
  /\ UNCHANGED <<credit, refused, removed, balance, base, rate, repeatWrite>>

Move ==
  /\ credit = "mirror" /\ ~removed
  /\ credit' = "posted"
  /\ pointers' = IF linked THEN {"debit", "posted"} ELSE {}
  /\ refused' = IF refused = {} THEN {} ELSE {"debit", "posted"}
  /\ pending' = TRUE
  /\ UNCHANGED <<linked, removed, balance, base, rate, spread, repeatWrite>>

Detach(reject) ==
  /\ linked
  /\ linked' = FALSE /\ pointers' = {} /\ spread' = NoSpread
  /\ refused' = IF reject THEN Legs ELSE {}
  /\ pending' = (pending \/ credit = "mirror")
  /\ UNCHANGED <<credit, removed, balance, base, rate, repeatWrite>>

UndoImport ==
  /\ ~removed
  /\ removed' = ~linked
  /\ UNCHANGED <<credit, linked, pointers, refused, pending, balance, base, rate, spread, repeatWrite>>

Deliver ==
  /\ pending
  /\ pending' = FALSE /\ balance' = credit
  /\ UNCHANGED <<credit, linked, pointers, refused, removed, base, rate, spread, repeatWrite>>

Change ==
  /\ base' \in Codes /\ rate' \in 0..2
  /\ UNCHANGED <<credit, linked, pointers, refused, removed, pending, balance, spread, repeatWrite>>

Rebuild(target) ==
  /\ linked /\ target = base /\ spread # Current
  /\ spread' = Current /\ repeatWrite' = (spread = Current)
  /\ UNCHANGED <<credit, linked, pointers, refused, removed, pending, balance, base, rate>>

Next ==
  \/ Link \/ Move \/ UndoImport \/ Deliver \/ Change
  \/ \E reject \in BOOLEAN : Detach(reject)
  \/ \E target \in Codes : Rebuild(target)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ credit \in Credits /\ balance \in Credits /\ pending \in BOOLEAN
  /\ base \in Codes /\ rate \in 0..2 /\ repeatWrite \in BOOLEAN
  /\ linked \in BOOLEAN /\ removed \in BOOLEAN
  /\ spread \in ({NoSpread} \cup (Codes \X (1..2)))
ExactLinks == IF linked THEN pointers = Legs ELSE pointers = {}
Canonical == refused = {} \/ (~linked /\ refused = Legs)
KeptLeg == linked => (~removed /\ Spend = {})
BalanceDelivery == ~pending => balance = credit
SpreadOwnership == ~linked => spread = NoSpread
ReplaySafe == ~repeatWrite
====
