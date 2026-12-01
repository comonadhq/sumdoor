---- MODULE AffectedSelection ----
EXTENDS Naturals

VARIABLES event, hasFullInput, hasUncoveredSource, mode

Events == {"pull_request", "merge_group", "push"}
Modes == {"full", "affected", "error"}

TypeOK ==
  /\ event \in Events
  /\ hasFullInput \in BOOLEAN
  /\ hasUncoveredSource \in BOOLEAN
  /\ mode \in Modes

Init ==
  /\ event = "merge_group"
  /\ hasFullInput = FALSE
  /\ hasUncoveredSource = FALSE
  /\ mode = "full"

RunProtectedEvent ==
  /\ event' \in {"merge_group", "push"}
  /\ hasFullInput' \in BOOLEAN
  /\ hasUncoveredSource' \in BOOLEAN
  /\ mode' = "full"

RunFullInputPr ==
  /\ event' = "pull_request"
  /\ hasFullInput' = TRUE
  /\ hasUncoveredSource' \in BOOLEAN
  /\ mode' = "full"

RunAffectedPr ==
  /\ event' = "pull_request"
  /\ hasFullInput' = FALSE
  /\ hasUncoveredSource' = FALSE
  /\ mode' = "affected"

RejectUncoveredSourcePr ==
  /\ event' = "pull_request"
  /\ hasFullInput' = FALSE
  /\ hasUncoveredSource' = TRUE
  /\ mode' = "error"

Next ==
  \/ RunProtectedEvent
  \/ RunFullInputPr
  \/ RunAffectedPr
  \/ RejectUncoveredSourcePr

Spec == Init /\ [][Next]_<<event, hasFullInput, hasUncoveredSource, mode>>

ProtectedEventsRunFull ==
  (event \in {"merge_group", "push"} \/ hasFullInput) => mode = "full"

UncoveredSourceNeverPasses ==
  (event = "pull_request" /\ ~hasFullInput /\ hasUncoveredSource) => mode = "error"
====
