---- MODULE Onboarding ----
EXTENDS Naturals

VARIABLES country, currency, account, client, caller, access, dismissed, observed, audit

vars == <<country, currency, account, client, caller, access, dismissed, observed, audit>>
Users == {"owner", "other"}
Kinds == {"portal", "key"}
Clients == {"absent", "active", "revoked", "renewable"}

View ==
  [requiredComplete |-> country /\ currency,
   firstData |-> account,
   aiClient |-> client \in {"active", "renewable"},
   bankEnabled |-> FALSE,
   showList |-> caller \notin dismissed /\ (~account \/ client \in {"absent", "revoked"}),
   empty |-> IF account THEN "none_yet" ELSE "no_data"]

Init ==
  /\ country \in BOOLEAN
  /\ currency \in BOOLEAN
  /\ account \in BOOLEAN
  /\ client \in Clients
  /\ caller \in Users
  /\ access \in Kinds
  /\ dismissed = {}
  /\ observed = View
  /\ audit = 0

Dismiss ==
  /\ access = "portal"
  /\ country /\ currency
  /\ dismissed' = dismissed \cup {caller}
  /\ UNCHANGED <<country, currency, account, client, caller, access, audit>>
  /\ observed' = View'

Read ==
  /\ observed' = View
  /\ UNCHANGED <<country, currency, account, client, caller, access, dismissed, audit>>

Next == Read \/ Dismiss
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ country \in BOOLEAN /\ currency \in BOOLEAN /\ account \in BOOLEAN
  /\ client \in Clients /\ access \in Kinds /\ caller \in Users
  /\ dismissed \subseteq Users /\ audit \in Nat

RequiredOnly == observed.requiredComplete = (country /\ currency)
DerivedSteps ==
  /\ observed.firstData = account
  /\ observed.aiClient = (client = "active" \/ client = "renewable")
  /\ ~observed.bankEnabled
CallerOnly ==
  /\ dismissed \subseteq {caller}
  /\ (access = "key" => dismissed = {})
  /\ audit = 0
Surface ==
  /\ observed.showList = (caller \notin dismissed /\ ~(observed.firstData /\ observed.aiClient))
  /\ (observed.empty = "none_yet") = observed.firstData
====
