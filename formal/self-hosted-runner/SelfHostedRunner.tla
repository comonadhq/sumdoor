---- MODULE SelfHostedRunner ----

RunnerSpecs == {
  "self-hosted",
  "self-hosted-list",
  "self-hosted-object",
  "group-only",
  "ubuntu-latest",
  "missing",
  "empty-inventory"
}
Outcomes == {"pass", "fail", "cancel"}
Phases == {"idle", "admitted", "running", "teardown", "done"}

IsSelfHosted(r) == r \in {"self-hosted", "self-hosted-list", "self-hosted-object"}

VARIABLES phase, runner, dbUp, outcome

vars == <<phase, runner, dbUp, outcome>>

Init ==
  /\ phase = "idle"
  /\ runner = "none"
  /\ dbUp = FALSE
  /\ outcome = "none"

AdmitJob(r) ==
  /\ phase = "idle"
  /\ r \in RunnerSpecs
  /\ IsSelfHosted(r)
  /\ phase' = "admitted"
  /\ runner' = r
  /\ UNCHANGED <<dbUp, outcome>>

StartDb ==
  /\ phase = "admitted"
  /\ phase' = "running"
  /\ dbUp' = TRUE
  /\ UNCHANGED <<runner, outcome>>

Finish(o) ==
  /\ phase \in {"admitted", "running"}
  /\ o \in Outcomes
  /\ (phase = "admitted" => o \in {"fail", "cancel"})
  /\ phase' = "teardown"
  /\ outcome' = o
  /\ UNCHANGED <<runner, dbUp>>

Teardown ==
  /\ phase = "teardown"
  /\ phase' = "done"
  /\ dbUp' = FALSE
  /\ UNCHANGED <<runner, outcome>>

Reset ==
  /\ phase = "done"
  /\ phase' = "idle"
  /\ runner' = "none"
  /\ outcome' = "none"
  /\ UNCHANGED <<dbUp>>

Next ==
  \/ \E r \in RunnerSpecs : AdmitJob(r)
  \/ StartDb
  \/ \E o \in Outcomes : Finish(o)
  \/ Teardown
  \/ Reset

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ phase \in Phases
  /\ runner \in RunnerSpecs \cup {"none"}
  /\ dbUp \in BOOLEAN
  /\ outcome \in Outcomes \cup {"none"}

AdmittedJobIsSelfHosted ==
  phase \in {"admitted", "running", "teardown", "done"} => IsSelfHosted(runner)

CleanAfterFinish ==
  phase \in {"idle", "done"} => ~dbUp

====
