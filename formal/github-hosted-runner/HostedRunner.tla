---- MODULE HostedRunner ----
EXTENDS Naturals

Runners == {"ubuntu_latest", "self_hosted", "invalid"}

VARIABLES runner, admitted

vars == <<runner, admitted>>

TypeOK ==
  /\ runner \in Runners
  /\ admitted \in BOOLEAN

Init ==
  /\ runner = "ubuntu_latest"
  /\ admitted = TRUE

AdmitHosted ==
  /\ runner' = "ubuntu_latest"
  /\ admitted' = TRUE

RejectOther ==
  /\ runner' \in {"self_hosted", "invalid"}
  /\ admitted' = FALSE

Next ==
  \/ AdmitHosted
  \/ RejectOther

Spec == Init /\ [][Next]_vars

AdmittedJobIsHosted ==
  admitted => runner = "ubuntu_latest"

====
