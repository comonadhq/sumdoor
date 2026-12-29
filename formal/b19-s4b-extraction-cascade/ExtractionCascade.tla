---- MODULE ExtractionCascade ----
EXTENDS Naturals

VARIABLES owner, score, initial, step, smart, value, asked, saved, audits, sent
vars == <<owner, score, initial, step, smart, value, asked, saved, audits, sent>>
inputs == <<owner, score, initial>>
output == <<saved, audits, sent>>
Values == {"valid", "missing", "invalid"}

Init ==
  /\ owner \in BOOLEAN /\ score \in {69,70} /\ initial \in Values
  /\ step = "start" /\ smart = FALSE /\ value = initial /\ asked = FALSE
  /\ saved = FALSE /\ audits = 0 /\ sent = 0

Extract ==
  /\ step = "start" /\ owner
  /\ smart' = (score < 70)
  /\ step' = IF smart' THEN "merge" ELSE "select"
  /\ UNCHANGED <<inputs, value, asked, output>>

Merge(candidate) ==
  /\ step = "merge"
  /\ value' = IF candidate = "valid" THEN candidate ELSE value
  /\ step' = "select"
  /\ UNCHANGED <<inputs, smart, asked, output>>

Select ==
  /\ step = "select"
  /\ asked' = (value # "valid")
  /\ step' = IF asked' THEN "retry" ELSE "check"
  /\ UNCHANGED <<inputs, smart, value, output>>

Retry(candidate) ==
  /\ step = "retry"
  /\ value' = IF candidate # "valid" THEN value ELSE candidate
  /\ step' = "check"
  /\ UNCHANGED <<inputs, smart, asked, output>>

Check ==
  /\ step = "check"
  /\ value' \in {value, "valid"}
  /\ step' = "commit"
  /\ UNCHANGED <<inputs, smart, asked, output>>

Refuse ==
  /\ step \in {"merge", "select", "retry", "check", "commit"}
  /\ step' = "start" /\ value' = initial /\ asked' = FALSE /\ smart' = FALSE
  /\ UNCHANGED <<inputs, output>>

Commit ==
  /\ step = "commit"
  /\ ~saved
  /\ saved' = TRUE /\ audits' = audits + 1 /\ step' = "publish"
  /\ UNCHANGED <<inputs, smart, value, asked, sent>>

Publish ==
  /\ step = "publish"
  /\ sent' = sent + 1 /\ step' = "done"
  /\ UNCHANGED <<inputs, smart, value, asked, saved, audits>>

Replay ==
  /\ step = "done"
  /\ step' = "commit"
  /\ UNCHANGED <<inputs, smart, value, asked, output>>

Next ==
  \/ Extract \/ (\E candidate \in Values : Merge(candidate) \/ Retry(candidate))
  \/ Select \/ Check \/ (Refuse /\ ~saved) \/ Commit \/ Publish \/ Replay
  \/ ((~owner \/ (step = "commit" /\ saved)) /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ owner \in BOOLEAN /\ score \in {69,70} /\ initial \in Values /\ value \in Values
  /\ step \in {"start","merge","select","retry","check","commit","publish","done"}
  /\ smart \in BOOLEAN /\ asked \in BOOLEAN /\ saved \in BOOLEAN
  /\ audits \in Nat /\ sent \in Nat

OwnSpace == step # "start" => owner
Threshold == step # "start" => (smart = (score < 70))
KeepValid == initial = "valid" => value = "valid"
Selective == step = "retry" => (asked /\ value # "valid")
CommitOnce == /\ audits = (IF saved THEN 1 ELSE 0)
              /\ sent <= audits
              /\ (saved => step \in {"publish","done","commit"})
====
