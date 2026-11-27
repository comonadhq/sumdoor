---- MODULE SelfHostedRunner ----
EXTENDS Naturals

RunnerSpecs == {"self-hosted", "self-hosted-list", "ubuntu-latest", "missing"}
Outcomes == {"pass", "fail", "cancel"}
Phases == {"idle", "admitted", "running", "teardown", "done"}

IsSelfHosted(r) == r \in {"self-hosted", "self-hosted-list"}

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

StartAndRun(o) ==
  /\ phase = "admitted"
  /\ o \in Outcomes
  /\ phase' = "teardown"
  /\ dbUp' = TRUE
  /\ outcome' = o
  /\ UNCHANGED <<runner>>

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
  \/ \E o \in Outcomes : StartAndRun(o)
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
