---- MODULE Home ----
EXTENDS Integers

VARIABLES user, scope, opted, stored, shown, hydrated, fresh, report, revision, current, prior
principal == <<user, scope>>
device == <<opted, stored, shown, hydrated, fresh>>
facts == <<revision, current, prior>>
vars == <<principal, device, facts, report>>

Users == {"owner", "other"}
Layouts == {"default", "reordered", "this_month"}
Inputs == Layouts \cup {"missing", "malformed", "old"}
Coverage == {"complete", "partial", "unavailable"}
Parse(raw, blocked) == IF blocked \/ raw \notin Layouts THEN "default" ELSE raw
Figures(who, rev, status) ==
  IF status = "unavailable" THEN "absent" ELSE <<who, rev, status>>
Read(who, allowed, rev, now, before) ==
  IF allowed THEN <<Figures(who,rev,now), Figures(who,rev,before)>> ELSE "denied"

Init ==
  /\ user \in Users /\ scope \in BOOLEAN /\ opted \in BOOLEAN
  /\ stored \in Inputs /\ shown = Parse(stored, opted)
  /\ hydrated = FALSE /\ fresh = FALSE
  /\ revision = 0 /\ current \in Coverage /\ prior \in Coverage
  /\ report = Read(user,scope,revision,current,prior)

Hydrate ==
  /\ ~hydrated /\ hydrated' = TRUE
  /\ stored' = IF opted THEN "missing" ELSE stored
  /\ UNCHANGED <<principal, shown, opted, fresh, facts, report>>

Choose ==
  /\ hydrated /\ shown' \in Layouts
  /\ stored' = IF opted THEN "missing" ELSE shown'
  /\ fresh' = ~opted
  /\ UNCHANGED <<principal, opted, hydrated, facts, report>>

Reset ==
  /\ hydrated /\ stored' = "missing" /\ shown' = "default"
  /\ fresh' = FALSE
  /\ UNCHANGED <<principal, opted, hydrated, facts, report>>

Object ==
  /\ hydrated /\ opted' = TRUE /\ stored' = "missing"
  /\ fresh' = FALSE /\ shown' = "default"
  /\ UNCHANGED <<principal, hydrated, facts, report>>

Allow ==
  /\ hydrated /\ opted /\ opted' = FALSE /\ shown' = "default"
  /\ UNCHANGED <<principal, stored, hydrated, fresh, facts, report>>

Visit ==
  /\ hydrated /\ user' \in Users /\ scope' \in BOOLEAN
  /\ hydrated' = FALSE /\ shown' = Parse(stored, opted)
  /\ report' = Read(user',scope',revision,current,prior)
  /\ UNCHANGED <<opted, stored, fresh, facts>>

Rebuild ==
  /\ hydrated /\ revision' = 1 - revision
  /\ current' \in Coverage /\ prior' \in Coverage
  /\ report' = Read(user,scope,revision',current',prior')
  /\ UNCHANGED <<principal, device>>

Next == Hydrate \/ Choose \/ Reset \/ Object \/ Allow \/ Visit \/ Rebuild
Spec == Init /\ [][Next]_vars
TypeOK == /\ user \in Users /\ scope \in BOOLEAN /\ revision \in {0,1}
          /\ stored \in Inputs /\ shown \in Layouts
          /\ current \in Coverage /\ prior \in Coverage
FirstPaint == ~hydrated => shown = Parse(stored, opted)
Privacy == (hydrated /\ opted) => (stored = "missing" /\ ~fresh)
Persistence == /\ fresh => (~opted /\ stored = shown)
               /\ (hydrated /\ ~opted) => shown = Parse(stored,FALSE)
Isolation == /\ ~scope => report = "denied"
             /\ scope => (\A i \in {1,2} : report[i] # "absent" => report[i][1] = user)
ReadBack == scope => /\ (report[1] = "absent") = (current = "unavailable")
                     /\ (report[2] = "absent") = (prior = "unavailable")
                     /\ report = Read(user,TRUE,revision,current,prior)
====
