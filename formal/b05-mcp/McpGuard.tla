---- MODULE McpGuard ----
EXTENDS FiniteSets

Tools == {"read_tool", "write_tool", "destructive_tool"}
Principals == {"read_only", "all_scopes", "disabled_write"}
Statuses == {"none", "ok", "forbidden_403", "confirm_required", "not_found_404"}

AllowedFor(p) ==
  IF p = "read_only" THEN {"read_tool"}
  ELSE IF p = "disabled_write" THEN {"read_tool", "destructive_tool"}
  ELSE Tools

VARIABLES principal, registered, confirmIssued, confirmVerified, destructiveExecuted, lastStatus

vars == <<principal, registered, confirmIssued, confirmVerified, destructiveExecuted, lastStatus>>

TypeOK ==
  /\ principal \in Principals
  /\ registered \subseteq Tools
  /\ confirmIssued \in BOOLEAN
  /\ confirmVerified \in BOOLEAN
  /\ destructiveExecuted \in BOOLEAN
  /\ lastStatus \in Statuses

Init ==
  /\ principal = "read_only"
  /\ registered = AllowedFor("read_only")
  /\ confirmIssued = FALSE
  /\ confirmVerified = FALSE
  /\ destructiveExecuted = FALSE
  /\ lastStatus = "none"

BeginRequest(p) ==
  /\ p \in Principals
  /\ principal' = p
  /\ registered' = AllowedFor(p)
  /\ confirmIssued' = FALSE
  /\ confirmVerified' = FALSE
  /\ destructiveExecuted' = FALSE
  /\ lastStatus' = "none"

CallVisibleRead ==
  /\ "read_tool" \in registered
  /\ lastStatus' = "ok"
  /\ UNCHANGED <<principal, registered, confirmIssued, confirmVerified, destructiveExecuted>>

CallHiddenTool(t) ==
  /\ t \in Tools \ registered
  /\ lastStatus' = "forbidden_403"
  /\ UNCHANGED <<principal, registered, confirmIssued, confirmVerified, destructiveExecuted>>

CallDestructiveWithoutConfirm ==
  /\ "destructive_tool" \in registered
  /\ ~confirmIssued
  /\ confirmIssued' = TRUE
  /\ confirmVerified' = FALSE
  /\ destructiveExecuted' = destructiveExecuted
  /\ lastStatus' = "confirm_required"
  /\ UNCHANGED <<principal, registered>>

CallDestructiveWithConfirm ==
  /\ "destructive_tool" \in registered
  /\ confirmIssued
  /\ confirmVerified' = TRUE
  /\ destructiveExecuted' = TRUE
  /\ lastStatus' = "ok"
  /\ UNCHANGED <<principal, registered, confirmIssued>>

Next ==
  \/ \E p \in Principals : BeginRequest(p)
  \/ CallVisibleRead
  \/ \E t \in Tools : CallHiddenTool(t)
  \/ CallDestructiveWithoutConfirm
  \/ CallDestructiveWithConfirm

Spec == Init /\ [][Next]_vars

DisabledNeverRegistered ==
  principal = "disabled_write" => "write_tool" \notin registered

UnscopedNeverRegistered ==
  principal = "read_only" => ("write_tool" \notin registered /\ "destructive_tool" \notin registered)

HiddenNever404 ==
  lastStatus /= "not_found_404"

DestructiveRequiresConfirm ==
  destructiveExecuted => confirmVerified

====
