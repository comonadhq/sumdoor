---- MODULE DeployPipeline ----
EXTENDS Naturals

VARIABLES filtersComplete, waitsForCheck, nonCancelling, buildCacheMounted, admitted

TypeOK ==
  /\ filtersComplete \in BOOLEAN
  /\ waitsForCheck \in BOOLEAN
  /\ nonCancelling \in BOOLEAN
  /\ buildCacheMounted \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ filtersComplete = TRUE
  /\ waitsForCheck = TRUE
  /\ nonCancelling = TRUE
  /\ buildCacheMounted = TRUE
  /\ admitted = TRUE

AdmitSafePipeline ==
  /\ filtersComplete' = TRUE
  /\ waitsForCheck' = TRUE
  /\ nonCancelling' = TRUE
  /\ buildCacheMounted' = TRUE
  /\ admitted' = TRUE

RejectUnsafePipeline ==
  /\ filtersComplete' \in BOOLEAN
  /\ waitsForCheck' \in BOOLEAN
  /\ nonCancelling' \in BOOLEAN
  /\ buildCacheMounted' \in BOOLEAN
  /\ ~(filtersComplete' /\ waitsForCheck' /\ nonCancelling' /\ buildCacheMounted')
  /\ admitted' = FALSE

Next ==
  \/ AdmitSafePipeline
  \/ RejectUnsafePipeline

Spec == Init /\ [][Next]_<<filtersComplete, waitsForCheck, nonCancelling, buildCacheMounted, admitted>>

AdmittedPipelineCoversDeps ==
  admitted => filtersComplete

AdmittedPipelineSafeDeploy ==
  admitted => (waitsForCheck /\ nonCancelling /\ buildCacheMounted)
====
