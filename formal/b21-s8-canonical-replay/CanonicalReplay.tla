---- MODULE CanonicalReplay ----
EXTENDS Naturals

VARIABLES example, locked, parts, edited, present, day, pending, editAt, recovery,
          attempt, node, seen, modified, stale, removed, changes, refusals,
          decision, sources, eligible, checked

paths == {"superseded", "merged", "direct", "cycle", "foreign", "crossed", "unstable"}
valid == {"superseded", "merged", "direct"}
decisions == {"owner", "other", "preview", "dismissed", "1", "1.5", "2", "2b"}
providers == {"saltedge", "plaid", "manual", "csv"}
inputs == <<example, locked, parts, edited, present, decision, sources>>
hold == <<day, pending, editAt, recovery>>
walk == <<attempt, node, seen, refusals>>
money == <<modified, stale, removed, changes>>
flag == <<eligible, checked>>
vars == <<inputs, hold, walk, money, flag>>

start == CASE example = "direct" -> "kept"
           [] example = "merged" -> "loser"
           [] OTHER -> "pending"
successor == CASE node = "pending" -> "loser"
               [] node = "loser" /\ example = "cycle" -> "pending"
               [] node = "loser" /\ example = "foreign" -> "away"
               [] node = "loser" -> "kept"
               [] OTHER -> "end"
refused == node \in seen \/ node = "away" \/ example \in {"crossed", "unstable"}
change == attempt \in {0, 1, 3}
finished == CASE example \in paths -> attempt = 5
              [] example = "flag" -> checked
              [] OTHER -> day = 9

Init ==
  /\ \/ /\ example \in paths /\ locked \in BOOLEAN /\ parts \in BOOLEAN
        /\ edited = FALSE /\ present = FALSE /\ decision = "none" /\ sources = <<>>
     \/ /\ example \in {"late", "delayed", "missing"} /\ edited \in BOOLEAN /\ present \in BOOLEAN
        /\ locked = FALSE /\ parts = FALSE /\ decision = "none" /\ sources = <<>>
     \/ /\ example = "flag" /\ decision \in decisions /\ sources \in providers \X providers
        /\ locked = FALSE /\ parts = FALSE /\ edited = FALSE /\ present = FALSE
  /\ day = 1 /\ pending = "held" /\ editAt = IF edited THEN "pending" ELSE "none"
  /\ recovery = 0 /\ attempt = 0 /\ node = start /\ seen = {} /\ refusals = 0
  /\ modified = {} /\ stale = FALSE /\ removed = {} /\ changes = 0
  /\ eligible = FALSE /\ checked = FALSE

Reset ==
  /\ example \in {"late", "delayed", "missing"} /\ day < 9
  /\ day' = CASE day = 1 -> 2 [] day = 2 -> 7 [] OTHER -> day + 1
  /\ LET carry == (example = "late" /\ day' = 2) \/ (example = "delayed" /\ day' = 8)
         expire == ~carry /\ pending = "held" /\ ~present /\ day' > 7
     IN /\ pending' = IF carry THEN "linked" ELSE IF expire THEN "excluded" ELSE pending
        /\ editAt' = IF carry /\ edited THEN "posted" ELSE editAt
        /\ recovery' = IF expire /\ edited THEN recovery + 1 ELSE recovery
  /\ UNCHANGED <<inputs, walk, money, flag>>

Follow ==
  /\ example \in paths /\ attempt < 5 /\ ~refused /\ successor # "end"
  /\ node' = successor /\ seen' = seen \cup {node}
  /\ UNCHANGED <<inputs, hold, attempt, refusals, money, flag>>

Advance ==
  /\ attempt' = attempt + 1 /\ node' = start /\ seen' = {}
  /\ UNCHANGED <<inputs, hold, flag>>

Reject ==
  /\ example \in paths /\ attempt < 5 /\ refused
  /\ Advance /\ refusals' = refusals + 1 /\ UNCHANGED money

Apply ==
  /\ example \in paths /\ attempt < 5 /\ ~refused /\ successor = "end"
  /\ Advance /\ UNCHANGED refusals
  /\ LET active == node \notin removed
         write == change /\ active /\ ~locked /\ ~parts /\ node \notin modified
         mark == change /\ active /\ ~locked /\ parts /\ ~stale
         erase == ~change /\ active
     IN /\ modified' = IF write THEN modified \cup {node} ELSE modified
        /\ stale' = (stale \/ mark)
        /\ removed' = IF erase THEN removed \cup {node} ELSE removed
        /\ changes' = IF write \/ mark \/ erase THEN changes + 1 ELSE changes

CheckFlag ==
  /\ example = "flag" /\ ~checked /\ checked' = TRUE
  /\ eligible' = (decision = "owner" /\ sources = <<"saltedge", "saltedge">>)
  /\ UNCHANGED <<inputs, hold, walk, money>>

Next == Reset \/ Follow \/ Reject \/ Apply \/ CheckFlag \/ (finished /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Window ==
  /\ (example = "late" /\ day >= 2 => pending = "linked")
  /\ (example = "delayed" => pending = IF day < 8 THEN "held" ELSE "linked")
  /\ (example = "missing" => pending = IF day <= 7 \/ present THEN "held" ELSE "excluded")
  /\ editAt = IF ~edited THEN "none" ELSE IF pending = "linked" THEN "posted" ELSE "pending"
  /\ recovery = IF edited /\ pending = "excluded" THEN 1 ELSE 0
Isolation ==
  /\ (example \in paths \ valid => refusals = attempt /\ money = <<{}, FALSE, {}, 0>>)
  /\ (example \in valid => refusals = 0)
Canonical ==
  /\ (modified \cup removed) \subseteq {"kept"}
  /\ (example \in valid => removed = IF attempt >= 3 THEN {"kept"} ELSE {})
LocksAndSum ==
  /\ modified = IF example \in valid /\ attempt > 0 /\ ~locked /\ ~parts THEN {"kept"} ELSE {}
  /\ stale = (example \in valid /\ attempt > 0 /\ ~locked /\ parts)
Once ==
  changes = (IF modified # {} \/ stale THEN 1 ELSE 0) + (IF removed # {} THEN 1 ELSE 0)
OwnerOnly ==
  eligible = (checked /\ decision = "owner" /\ sources[1] = "saltedge" /\ sources[2] = "saltedge")
Completion == <>finished
====
