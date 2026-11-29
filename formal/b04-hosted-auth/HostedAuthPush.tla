---- MODULE HostedAuthPush ----
EXTENDS Naturals

Modes == {"dry_run", "apply"}
ExitCodes == {0, 1, 2, 3}

VARIABLES mode, siteUrlOk, postgrestOk, readbackOk, patched, secretLeaked, exitCode

vars == <<mode, siteUrlOk, postgrestOk, readbackOk, patched, secretLeaked, exitCode>>

TypeOK ==
  /\ mode \in Modes
  /\ siteUrlOk \in BOOLEAN
  /\ postgrestOk \in BOOLEAN
  /\ readbackOk \in BOOLEAN
  /\ patched \in BOOLEAN
  /\ secretLeaked \in BOOLEAN
  /\ exitCode \in ExitCodes

Init ==
  /\ mode = "dry_run"
  /\ siteUrlOk = TRUE
  /\ postgrestOk = TRUE
  /\ readbackOk = TRUE
  /\ patched = FALSE
  /\ secretLeaked = FALSE
  /\ exitCode = 0

RunDryRunOk ==
  /\ mode' = "dry_run"
  /\ siteUrlOk' \in BOOLEAN
  /\ postgrestOk' = TRUE
  /\ readbackOk' = TRUE
  /\ patched' = FALSE
  /\ secretLeaked' = FALSE
  /\ exitCode' = 0

RunDryRunPostgrestMismatch ==
  /\ mode' = "dry_run"
  /\ siteUrlOk' \in BOOLEAN
  /\ postgrestOk' = FALSE
  /\ readbackOk' = FALSE
  /\ patched' = FALSE
  /\ secretLeaked' = FALSE
  /\ exitCode' = 1

ApplyRefusedWrongSiteUrl ==
  /\ mode' = "apply"
  /\ siteUrlOk' = FALSE
  /\ postgrestOk' \in BOOLEAN
  /\ readbackOk' = FALSE
  /\ patched' = FALSE
  /\ secretLeaked' = FALSE
  /\ exitCode' = 2

ApplyOk ==
  /\ mode' = "apply"
  /\ siteUrlOk' = TRUE
  /\ postgrestOk' = TRUE
  /\ readbackOk' = TRUE
  /\ patched' = TRUE
  /\ secretLeaked' = FALSE
  /\ exitCode' = 0

ApplyReadbackMismatch ==
  /\ mode' = "apply"
  /\ siteUrlOk' = TRUE
  /\ postgrestOk' \in BOOLEAN
  /\ readbackOk' = FALSE
  /\ patched' = TRUE
  /\ secretLeaked' = FALSE
  /\ exitCode' = 1

ApplyApiFailure ==
  /\ mode' \in Modes
  /\ siteUrlOk' \in BOOLEAN
  /\ postgrestOk' \in BOOLEAN
  /\ readbackOk' = FALSE
  /\ patched' = FALSE
  /\ secretLeaked' = FALSE
  /\ exitCode' = 3

Next ==
  \/ RunDryRunOk
  \/ RunDryRunPostgrestMismatch
  \/ ApplyRefusedWrongSiteUrl
  \/ ApplyOk
  \/ ApplyReadbackMismatch
  \/ ApplyApiFailure

Spec == Init /\ [][Next]_vars

DryRunNeverPatches ==
  mode = "dry_run" => ~patched

WrongSiteUrlNeverPatches ==
  ~siteUrlOk => ~patched

ReadbackMismatchNeverExitsZero ==
  (~readbackOk \/ ~postgrestOk) => exitCode # 0

SecretsNeverLeak ==
  ~secretLeaked

====
