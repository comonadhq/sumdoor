---- MODULE Refunds ----
EXTENDS Naturals

VARIABLES history, liability, linked, override, locked, base, available,
          kind, band, split, snapshot, redundant

vars == <<history, liability, linked, override, locked, base, available,
          kind, band, split, snapshot, redundant>>

Histories == {"none", "foreign", "outflow", "purchase"}
Bases == {"GBP", "USD"}
Absent == <<"none", "missing">>
Frozen == <<"GBP", "locked">>
Kinds == {"standard", "refund", "transfer"}
Bands == {"income", "refund", "transfer", "chosen"}

Kind(h, pair) == IF pair THEN "transfer"
                 ELSE IF liability \/ h \in {"outflow", "purchase"} THEN "refund"
                 ELSE "standard"
Band(k) == IF override THEN "chosen" ELSE IF k = "standard" THEN "income" ELSE k

Rate(h, pair, target, ready) ==
  IF locked THEN Frozen
  ELSE IF ~pair /\ h = "purchase" THEN
    IF ready THEN <<target, "purchase">> ELSE Absent
  ELSE <<target, "credit">>

Init ==
  /\ history = "none" /\ liability \in BOOLEAN /\ linked = FALSE
  /\ override \in BOOLEAN /\ locked \in BOOLEAN
  /\ base = "GBP" /\ available = FALSE
  /\ kind = Kind(history, linked) /\ band = Band(kind) /\ split = band
  /\ snapshot = Rate(history, linked, base, available)
  /\ redundant = FALSE

Apply(h, pair, target, ready) ==
  /\ history' = h /\ linked' = pair /\ base' = target /\ available' = ready
  /\ kind' = Kind(h, pair) /\ band' = Band(kind') /\ split' = band'
  /\ snapshot' = Rate(h, pair, target, ready)
  /\ redundant' = (/\ <<h, pair, target, ready>> = <<history, linked, base, available>>
                   /\ <<kind', band', split', snapshot'>> # <<kind, band, split, snapshot>>)
  /\ UNCHANGED <<liability, override, locked>>

Assign == \E h \in Histories : Apply(h, linked, base, available)
Pair == Apply(history, ~linked, base, available)
Retry == Apply(history, linked, base, TRUE)
Switch == \E target \in Bases, ready \in BOOLEAN : Apply(history, linked, target, ready)
Next == Assign \/ Pair \/ Retry \/ Switch
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ kind \in Kinds /\ band \in Bands /\ split \in Bands
  /\ base \in Bases /\ history \in Histories
  /\ snapshot \in ({Absent, Frozen} \cup (Bases \X {"purchase", "credit"}))
KindPolicy ==
  /\ (linked <=> kind = "transfer")
  /\ (kind = "refund" <=> ~linked /\ (liability \/ history \in {"outflow", "purchase"}))
SplitPolicy ==
  /\ band = split /\ (override => band = "chosen")
  /\ (~override /\ linked => band = "transfer")
  /\ (kind = "refund" => band # "income")
RateOwnership ==
  ~locked => IF history = "purchase" /\ ~linked
             THEN snapshot = (IF available THEN <<base, "purchase">> ELSE Absent)
             ELSE snapshot = <<base, "credit">>
LockPreserved == locked => snapshot = Frozen
ReplaySafe == ~redundant
====
