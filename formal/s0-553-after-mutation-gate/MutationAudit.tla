---- MODULE MutationAudit ----
EXTENDS Naturals

VARIABLES paths, later, verdict
vars == <<paths, later, verdict>>

Path == [exit : {"return", "throw", "fallthrough"},
         call : {"verified", "wrongModule", "conditional", "absent"}]

Init ==
  /\ paths \in [1..2 -> Path]
  /\ later \in BOOLEAN
  /\ verdict = "pending"

Outcome(p) ==
  IF p.exit = "throw" THEN "throw"
  ELSE IF p.call = "verified" THEN "recorded"
  ELSE IF p.exit = "return" THEN "missing"
  ELSE "next"

Join(a, b) ==
  IF "missing" \in {a, b} THEN "missing"
  ELSE IF "next" \in {a, b} THEN "next"
  ELSE IF "recorded" \in {a, b} THEN "recorded"
  ELSE "throw"

Decide ==
  /\ verdict = "pending"
  /\ UNCHANGED <<paths, later>>
  /\ LET result == Join(Outcome(paths[1]), Outcome(paths[2]))
         safe == result \in {"throw", "recorded"} \/ (result = "next" /\ later)
     IN verdict' = IF safe THEN "pass" ELSE "fail"

Next == Decide \/ (verdict # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ paths \in [1..2 -> Path]
  /\ later \in BOOLEAN
  /\ verdict \in {"pending", "pass", "fail"}

Audited(p) == p.call = "verified" \/ (p.exit = "fallthrough" /\ later)

EveryCommitAudited ==
  verdict = "pass" => \A i \in 1..2 : paths[i].exit # "throw" => Audited(paths[i])

RejectionHasWitness ==
  verdict = "fail" => \E i \in 1..2 : paths[i].exit # "throw" /\ ~Audited(paths[i])

====
