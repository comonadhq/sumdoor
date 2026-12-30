---- MODULE Display ----
EXTENDS Integers, FiniteSets

Dates == 1..2
Values == {-2,0,2}
Evidence == {{} , {-2}, {0}, {2}}
Terms == {"locked","instant","notice","unknown"}
VARIABLES daily, current, masked, terms, comparable, view
inputs == <<daily, current, masked, terms, comparable>>
vars == <<inputs,view>>

Init ==
  /\ daily \in [Dates -> Evidence]
  /\ current \in Values
  /\ masked \in BOOLEAN
  /\ terms \in Terms
  /\ comparable \in BOOLEAN
  /\ view = [state |-> "start"]

Covered == {d \in Dates : daily[d] # {}}
Value(d) == CHOOSE v \in daily[d] : TRUE
ValuesByDate == {<<d,Value(d)>> : d \in Covered}
Shown == IF masked THEN {} ELSE ValuesByDate
Headline == IF masked THEN {} ELSE {current}
Change == IF comparable /\ ~masked /\ Covered = Dates /\ {current} = daily[2]
          THEN {Value(2) - Value(1)} ELSE {}
Summary == [headline |-> Headline, change |-> Change, gaps |-> Dates \ Covered]

Render ==
  /\ view.state = "start"
  /\ UNCHANGED inputs
  /\ view' = [state |-> "shown", home |-> Summary, accounts |-> Summary,
              chart |-> Shown, table |-> Shown, tooltip |-> Shown,
              access |-> [term \in Terms |-> IF terms = term THEN Headline ELSE {}]]

Next == Render \/ (view.state = "shown" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Visible == view.state = "shown"
TypeOK ==
  /\ view.state \in {"start","shown"}
  /\ (Visible => view.chart \subseteq (Dates \X Values) /\ DOMAIN view.access = Terms)
SameReport ==
  Visible =>
    /\ view.home = view.accounts
    /\ view.accounts.gaps = {d \in Dates : daily[d] = {}}
    /\ (~masked => view.home.headline = {current})
    /\ (view.home.change # {} => comparable /\ Covered = Dates /\ daily[2] = {current})
DatedOnly ==
  Visible =>
    /\ view.table = view.chart
    /\ view.tooltip = view.chart
    /\ (~masked => \A d \in Dates : \A n \in Values : (<<d,n>> \in view.chart <=> daily[d] = {n}))
Private ==
  Visible /\ masked =>
    /\ view.accounts.headline = {} /\ view.home.change = {}
    /\ view.chart = {} /\ view.tooltip = {} /\ view.table = {}
    /\ \A term \in Terms : view.access[term] = {}
AccessTerms ==
  Visible => \A term \in Terms :
    view.access[term] = (IF term = terms /\ ~masked THEN {current} ELSE {})
====
