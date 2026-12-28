---- MODULE Mapping ----
EXTENDS Naturals

VARIABLES duplicate, caller, preset, reply, rows, batch, pure, covered,
          stage, admitted, called, samples, outcome, stored

inputs == <<duplicate, caller, preset, reply, rows, batch, pure, covered>>
vars == <<inputs, stage, admitted, called, samples, outcome, stored>>

Init ==
  /\ duplicate \in BOOLEAN
  /\ caller \in {"none", "valid", "invalid"}
  /\ preset \in BOOLEAN
  /\ reply \in {"missing_key", "valid", "invalid_answer", "no_golden", "unavailable"}
  /\ rows \in 0..3
  /\ batch \in {"own_pending", "foreign", "closed", "removed", "other_source"}
  /\ pure \in BOOLEAN
  /\ covered \in BOOLEAN
  /\ stage = "start"
  /\ outcome = "none"
  /\ samples = 0
  /\ admitted = FALSE
  /\ called = FALSE
  /\ stored = FALSE

Propose ==
  /\ stage = "start"
  /\ UNCHANGED <<inputs, stored>>
  /\ stage' = "proposed"
  /\ admitted' = (pure /\ covered)
  /\ called' = (~duplicate /\ caller = "none" /\ ~preset /\ reply # "missing_key")
  /\ samples' = IF called' THEN (IF rows > 2 THEN 2 ELSE rows) ELSE 0
  /\ outcome' = CASE duplicate -> "duplicate_headers"
                     [] ~duplicate /\ caller = "invalid" -> "invalid_mapping"
                     [] ~duplicate /\ caller = "valid" -> "caller"
                     [] ~duplicate /\ caller = "none" /\ preset -> "preset"
                     [] OTHER -> CASE reply = "valid" -> "model"
                                      [] reply \in {"missing_key", "unavailable"} -> "503"
                                      [] OTHER -> "manual"

Persist ==
  /\ stage = "proposed"
  /\ stage' = "checked"
  /\ UNCHANGED <<inputs, admitted, called, samples, outcome>>
  /\ stored' = (batch = "own_pending" /\ outcome \in {"preset", "caller", "model"})

Next == Propose \/ Persist \/ (stage = "checked" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stage \in {"start", "proposed", "checked"}
  /\ outcome \in {"none", "duplicate_headers", "invalid_mapping",
                  "caller", "preset", "model", "manual", "503"}
  /\ called \in BOOLEAN /\ stored \in BOOLEAN /\ samples \in 0..3

BuildAllowed == stage # "start" => (admitted = (pure /\ covered))

LimitedRequest ==
  /\ (called => (~duplicate /\ caller = "none" /\ ~preset /\ reply # "missing_key"))
  /\ (~called => samples = 0)
  /\ samples <= 2 /\ samples <= rows

SourceChoice ==
  stage # "start" =>
    /\ (outcome = "duplicate_headers") = duplicate
    /\ (outcome = "invalid_mapping") = (~duplicate /\ caller = "invalid")
    /\ (outcome = "caller") = (~duplicate /\ caller = "valid")
    /\ (outcome = "preset") = (~duplicate /\ caller = "none" /\ preset)
    /\ (outcome = "model") = (called /\ reply = "valid")
    /\ (outcome = "manual") = (called /\ reply \in {"no_golden", "invalid_answer"})
    /\ (outcome = "503") = (~duplicate /\ caller = "none" /\ ~preset /\
                             reply \in {"missing_key", "unavailable"})

WriteScope ==
  stored = (stage = "checked" /\ batch = "own_pending" /\
            outcome \in {"caller", "model", "preset"})
====
