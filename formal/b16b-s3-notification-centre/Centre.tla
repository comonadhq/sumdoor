---- MODULE Centre ----
EXTENDS Naturals, FiniteSets, Sequences

VARIABLES stage, scopes, requested, locked, reset, rows, detail, unread, audits,
          override, quiet, sibling, written, badge, outside

own == {"review", "key"}
inputs == <<scopes, requested, locked, reset>>
screen == <<rows, detail, badge, outside>>
settings == <<override, quiet, sibling, written>>
vars == <<stage, inputs, screen, unread, audits, settings>>
entity(r) == IF r = "review" THEN "transactions" ELSE "profile"
allowed == requested \subseteq own
changed == IF allowed THEN requested \cap unread ELSE {}

Init ==
  /\ stage = "list"
  /\ scopes \in SUBSET {"transactions", "profile"}
  /\ requested \in {own, {"review"}, {"review","audit"}, {"key","foreign"}}
  /\ locked \in BOOLEAN /\ reset \in BOOLEAN
  /\ unread = own /\ audits = <<>>
  /\ rows = {} /\ detail = {} /\ badge = 0 /\ outside = 0
  /\ override = "off" /\ quiet = "default" /\ sibling = 0 /\ written = FALSE

List ==
  /\ stage = "list" /\ stage' = "mark"
  /\ rows' = {"review","key","foreign","audit"} \cap own
  /\ detail' = {r \in rows' : entity(r) \in scopes}
  /\ badge' = Cardinality(unread)
  /\ UNCHANGED <<inputs, unread, audits, settings, outside>>

Mark ==
  /\ stage \in {"mark","retry"}
  /\ stage' = IF stage = "mark" THEN "retry" ELSE "patch"
  /\ unread' = unread \ changed
  /\ audits' = IF changed = {} THEN audits ELSE Append(audits,changed)
  /\ badge' = Cardinality(unread')
  /\ UNCHANGED <<inputs, settings, rows, detail, outside>>

Sibling ==
  /\ stage = "patch" /\ sibling = 0 /\ sibling' = 1
  /\ UNCHANGED <<stage, inputs, screen, unread, audits, override, quiet, written>>

Patch ==
  /\ stage = "patch" /\ ~written /\ written' = TRUE
  /\ override' = IF locked THEN override ELSE IF reset THEN "absent" ELSE "on"
  /\ quiet' = IF locked THEN quiet ELSE "custom"
  /\ UNCHANGED <<stage, inputs, screen, unread, audits, sibling>>

Finish ==
  /\ stage = "patch" /\ written /\ sibling = 1 /\ stage' = "done"
  /\ UNCHANGED <<inputs, screen, unread, audits, settings>>

Next == List \/ Mark \/ Sibling \/ Patch \/ Finish \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

RowScope == stage # "list" =>
  /\ rows = own
  /\ detail = {r \in own : entity(r) \in scopes}
AllOrNone == stage \in {"retry","patch","done"} =>
  unread = (IF allowed THEN own \ requested ELSE own)
Once == audits = (IF unread = own THEN <<>> ELSE <<own \ unread>>)
Preferences ==
  /\ IF locked \/ ~written THEN override = "off" /\ quiet = "default"
     ELSE override = (IF reset THEN "absent" ELSE "on") /\ quiet = "custom"
  /\ stage = "done" => sibling = 1
PrivateView == outside = 0 /\ (stage # "list" => badge = Cardinality(unread))
Completion == <>(stage = "done")
====
