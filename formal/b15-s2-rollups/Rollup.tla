---- MODULE Rollup ----
EXTENDS Integers

VARIABLES own, whole, complete, sameBasis, sameCurrency, stable, auditOK,
          source, initial, stored, audits, step, used, answer
facts == <<own, whole, complete, sameBasis, sameCurrency, stable, auditOK, source, initial>>
vars == <<facts, stored, audits, step, used, answer>>
Eligible == own /\ whole /\ complete /\ sameBasis /\ sameCurrency /\ stable
Current == stored = source
CanWrite == own /\ stable /\ ~Current
Missing == -1

Init ==
  /\ own \in BOOLEAN /\ whole \in BOOLEAN /\ complete \in BOOLEAN
  /\ sameBasis \in BOOLEAN /\ sameCurrency \in BOOLEAN /\ stable \in BOOLEAN
  /\ auditOK \in BOOLEAN /\ source \in 0..1 /\ initial \in -1..1
  /\ stored = initial /\ audits = 0 /\ step = "start" /\ used = FALSE /\ answer = Missing

Read ==
  /\ step \in {"start", "retry"}
  /\ LET hit == Eligible /\ Current
     IN /\ used' = hit
        /\ answer' = IF ~own THEN Missing ELSE IF hit THEN stored ELSE source
  /\ step' = IF step = "start" THEN "write" ELSE "done"
  /\ UNCHANGED <<facts, stored, audits>>

Replace ==
  /\ step \in {"write", "again"}
  /\ LET commit == CanWrite /\ (auditOK \/ step = "again")
     IN /\ stored' = IF commit THEN source ELSE stored
        /\ audits' = IF commit THEN audits + 1 ELSE audits
  /\ step' = IF step = "write" THEN "again" ELSE "retry"
  /\ UNCHANGED <<facts, answer, used>>

Next == Read \/ Replace \/ (step = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == stored \in -1..1 /\ answer \in -1..1 /\ used \in BOOLEAN /\ audits \in Nat
OwnSpace == ~own => (answer = Missing /\ stored = initial /\ ~used)
Fresh == used => Eligible /\ Current
Equivalent == (own /\ step # "start") => answer = source
Atomic == (stored # initial) <=> (audits = 1)
Retry == audits <= 1 /\ ((step = "again" /\ ~auditOK) => stored = initial)
         /\ ((own /\ stable /\ step = "done") => Current)
====
