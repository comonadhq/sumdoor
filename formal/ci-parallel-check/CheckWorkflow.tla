---- MODULE CheckWorkflow ----
EXTENDS Naturals

Events == {"pull_request", "merge_group", "push_main"}
Results == {"pending", "success", "failure", "cancelled"}

VARIABLES event, cancelInProgress, staticRes, buildRes, unitRes, dbAppRes, dbSchemaRes, checkRes

vars == <<event, cancelInProgress, staticRes, buildRes, unitRes, dbAppRes, dbSchemaRes, checkRes>>

TypeOK ==
  /\ event \in Events
  /\ cancelInProgress \in BOOLEAN
  /\ staticRes \in Results
  /\ buildRes \in Results
  /\ unitRes \in Results
  /\ dbAppRes \in Results
  /\ dbSchemaRes \in Results
  /\ checkRes \in Results

Init ==
  /\ event \in Events
  /\ cancelInProgress = (event = "pull_request")
  /\ staticRes = "pending"
  /\ buildRes = "pending"
  /\ unitRes = "pending"
  /\ dbAppRes = "pending"
  /\ dbSchemaRes = "pending"
  /\ checkRes = "pending"

CompleteAllPass ==
  /\ checkRes = "pending"
  /\ staticRes' = "success"
  /\ buildRes' = "success"
  /\ unitRes' = "success"
  /\ dbAppRes' = "success"
  /\ dbSchemaRes' = "success"
  /\ checkRes' = "success"
  /\ UNCHANGED <<event, cancelInProgress>>

CompleteWithFailure ==
  /\ checkRes = "pending"
  /\ staticRes' = "success"
  /\ buildRes' = "success"
  /\ unitRes' = "success"
  /\ dbAppRes' = "failure"
  /\ dbSchemaRes' = "success"
  /\ checkRes' = "failure"
  /\ UNCHANGED <<event, cancelInProgress>>

CancelSupersededPr ==
  /\ checkRes = "pending"
  /\ cancelInProgress = TRUE
  /\ staticRes' = "cancelled"
  /\ buildRes' = "cancelled"
  /\ unitRes' = "cancelled"
  /\ dbAppRes' = "cancelled"
  /\ dbSchemaRes' = "cancelled"
  /\ checkRes' = "cancelled"
  /\ UNCHANGED <<event, cancelInProgress>>

Next ==
  \/ CompleteAllPass
  \/ CompleteWithFailure
  \/ CancelSupersededPr
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

ProtectedEventsNeverCancel ==
  (event \in {"merge_group", "push_main"}) => (cancelInProgress = FALSE /\ checkRes /= "cancelled")

AggregatorRequiresAllSuccess ==
  (checkRes = "success") =>
    (staticRes = "success" /\ buildRes = "success" /\ unitRes = "success" /\ dbAppRes = "success" /\ dbSchemaRes = "success")

====
