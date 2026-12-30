---- MODULE Lifecycle ----
EXTENDS Naturals, Sequences, FiniteSets

VARIABLES stage, price, pattern, changePayer, muted, february, elapsed, paid,
          due, seen, payer, tolerance, status, events

inputs == <<price, pattern, changePayer, muted, february, elapsed, paid>>
result == <<seen, payer, tolerance, status, events>>
vars == <<stage, inputs, due, result>>
Delta == IF price < 100 THEN 100 - price ELSE price - 100
Seed == IF pattern = "fixed" THEN 2 ELSE 40
InRange == pattern = "agnostic" \/ Delta * 100 <= 100 * 25
Returns == paid /\ InRange
NextPayer == IF changePayer THEN "b" ELSE "a"
hinted == february # 0
Offset(step) == IF hinted /\ step < 3 THEN 3 ELSE step
Lengths == IF hinted THEN <<february, 31, 30>> ELSE <<30>>
Period == Lengths[Offset(1)]
Clamp(day, length) == IF day > length THEN length ELSE day
Anchor(prior, observed, length) ==
  IF observed = length /\ prior > observed THEN prior ELSE observed
Grace(days) == IF days <= 45 THEN 4 ELSE IF days <= 120 THEN 7 ELSE 14
Window == Grace(Period)
PriceAlert == pattern # "agnostic" /\ (Delta = 25 \/ Delta > tolerance)
Emit(guard, kind) == IF guard THEN <<kind>> ELSE <<>>
Learned ==
  LET fits(p) == p*p*(200+price)*(200+price) >= 20000*Delta*Delta
  IN IF pattern = "agnostic" THEN 40
     ELSE CHOOSE p \in 2..40 : fits(p) /\ (p = 2 \/ ~fits(p-1))

Init ==
  /\ stage = "start"
  /\ price \in {74, 75, 98, 100, 102, 103, 125, 126, 180}
  /\ pattern \in {"fixed", "variable", "agnostic"}
  /\ changePayer \in BOOLEAN /\ muted \in BOOLEAN
  /\ february \in {0, 28, 29} /\ paid \in BOOLEAN
  /\ elapsed \in (IF hinted THEN {30, 60, 89, 90, 93, 94, 95, 104, 105, 106}
                 ELSE {30, 34, 35, 45, 46})
  /\ due = 0 /\ seen = {1, 2} /\ payer = "a" /\ tolerance = Seed
  /\ status = IF muted THEN "muted" ELSE "early"
  /\ events = <<>>

Schedule ==
  /\ stage = "start" /\ stage' = "scheduled"
  /\ due' = IF hinted THEN Lengths[1] + Lengths[2] + Period ELSE Period
  /\ UNCHANGED <<inputs, result>>

Advance ==
  /\ stage = "scheduled" /\ stage' = "advanced"
  /\ LET missed == ~muted /\ elapsed > due + Window
         ended == ~muted /\ 2 * elapsed > 2 * due + Period
     IN /\ events' = Emit(missed, "missed") \o Emit(ended, "tombstoned")
        /\ status' = IF ended THEN "tombstoned" ELSE status
  /\ UNCHANGED <<inputs, due, seen, payer, tolerance>>

Receive ==
  /\ stage \in {"advanced", "received"}
  /\ stage' = IF stage = "advanced" THEN "received" ELSE "done"
  /\ IF Returns /\ 3 \notin seen
     THEN /\ seen' = seen \cup {3} /\ payer' = NextPayer
          /\ events' = events \o Emit(Len(events) > 0, "resumed")
                              \o Emit(PriceAlert, "amount_changed")
                              \o Emit(payer # NextPayer, "account_changed")
                              \o <<"matured">>
          /\ status' = IF muted THEN "muted" ELSE "mature"
          /\ tolerance' = Learned
     ELSE UNCHANGED result
  /\ UNCHANGED <<inputs, due>>

Next == Schedule \/ Advance \/ Receive \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Final == stage \in {"received", "done"}
Admitted == Final /\ paid /\ (pattern = "agnostic" \/ price \in 75..125)
Expected == CASE february = 28 -> 89 [] february = 29 -> 90 [] OTHER -> 30
Miss == ~muted /\ elapsed >= Expected + 5
End == ~muted /\ elapsed >= Expected + 16
TimeEvents == Emit(Miss, "missed") \o Emit(End, "tombstoned")
AmountEvent == \/ pattern = "fixed" /\ price \notin {98, 100, 102}
               \/ pattern = "variable" /\ price \in {75, 125}
ChangeEvents == Emit(Miss, "resumed") \o Emit(AmountEvent, "amount_changed")
                \o Emit(changePayer, "account_changed") \o <<"matured">>
TypeOK == /\ stage \in {"start","scheduled","advanced","received","done"}
          /\ seen \subseteq {1,2,3} /\ tolerance \in 2..40 /\ payer \in {"a","b"}
          /\ status \in {"early","mature","muted","tombstoned"}
Membership == /\ seen = (IF Admitted THEN {1,2,3} ELSE {1,2})
              /\ payer = (IF Admitted /\ changePayer THEN "b" ELSE "a")
Variation == tolerance = (IF ~Admitted THEN Seed ELSE
                         CASE pattern = "agnostic" -> 40
                           [] price = 75 -> 13
                           [] price = 125 -> 11
                           [] OTHER -> 2)
Calendar == /\ (stage # "start" => due = Expected)
            /\ Offset(3) = 3 /\ Offset(12) = 12
            /\ Period = 30
            /\ (\A d \in 28..31, n \in 28..31 : Anchor(d, Clamp(d, n), n) = d)
            /\ Grace(45) = 4 /\ Grace(46) = 7
            /\ Grace(120) = 7 /\ Grace(121) = 14
Transitions == stage = "advanced" \/ Final =>
  /\ events = (IF Admitted THEN TimeEvents \o ChangeEvents ELSE TimeEvents)
  /\ status = (IF muted THEN "muted" ELSE IF Admitted THEN "mature"
               ELSE IF End THEN "tombstoned" ELSE "early")
Once == Len(events) = Cardinality({events[i] : i \in DOMAIN events})
====
