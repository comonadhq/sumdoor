---- MODULE MerchantResolution ----
EXTENDS Naturals

VARIABLES pool, importsDb, stage, eligible, winner, gate
inputs == <<pool, importsDb>>
vars == <<inputs, stage, eligible, winner, gate>>

User == 0
Regex == 4
Trigram == 6
Descriptor == 7
AliasTiers == 1..5
Candidate(t, s, state) == [tier |-> t, scope |-> s, status |-> state]
Options ==
  {Candidate(t, "global", "approved") : t \in User..Trigram}
  \cup {Candidate(t, s, "approved") : t \in AliasTiers, s \in {"own", "foreign", "noProvider"}}
  \cup {Candidate(t, "global", state) : t \in 1..Trigram, state \in {"pending", "rejected", "retired", "mismatch"}}
  \cup {Candidate(t, "global", "inactive") : t \in AliasTiers}
  \cup {Candidate(Trigram, "global", "ambiguous")}
Fallback == Candidate(Descriptor, "none", "unresolved")

Init ==
  /\ pool \in {{a,b} : a \in Options, b \in Options} \cup {{}}
  /\ importsDb \in BOOLEAN
  /\ stage = "input" /\ eligible = {} /\ winner = Fallback /\ gate = FALSE

Filter ==
  /\ stage = "input"
  /\ eligible' = {c \in pool : c.status = "approved" /\
                   (c.scope = "global" \/ (c.scope = "own" /\ c.tier # Regex))}
  /\ gate' = ~importsDb
  /\ stage' = "rank"
  /\ UNCHANGED <<inputs, winner>>

Better(a,b) ==
  a.tier < b.tier \/ (a.tier = b.tier /\ a.scope = "own" /\ b.scope = "global")

Select ==
  /\ stage = "rank"
  /\ winner' = IF eligible = {} THEN Fallback
                ELSE CHOOSE a \in eligible : ~(\E b \in eligible : Better(b,a))
  /\ stage' = "done"
  /\ UNCHANGED <<inputs, eligible, gate>>

Next == Filter \/ Select \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Allowed == {c \in pool : c.status = "approved" /\ c.scope \in {"global", "own"}
                          /\ (c.tier # Regex \/ c.scope = "global")}
Pure == stage # "input" => (gate = ~importsDb)
ApprovedOnly == \A c \in eligible : c.status = "approved"
SpaceOnly == \A c \in eligible : c.scope = "global" \/ (c.scope = "own" /\ c.tier # Regex)
Ordered == stage = "done" =>
  /\ winner \in Allowed \cup {Fallback}
  /\ \A c \in Allowed : winner.tier <= c.tier
OwnFirst == stage = "done" =>
  \A c \in Allowed : (c.tier = winner.tier /\ c.scope = "own") => winner = c
Unresolved == stage = "done" => ((winner = Fallback) = (Allowed = {}))
====
