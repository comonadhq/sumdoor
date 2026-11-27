---- MODULE SchemaDriftLifecycle ----
EXTENDS Naturals, FiniteSets

Jobs == {"j1", "j2", "j3"}
MaxSlots == 1
JobStates == {
  "queued",
  "running",
  "terminating",
  "done_ok",
  "done_err",
  "done_timeout",
  "done_abort_mid",
  "done_abort_pre"
}
DoneStates == {"done_ok", "done_err", "done_timeout", "done_abort_mid", "done_abort_pre"}
SpawnedFailureStates == {"done_err", "done_timeout", "done_abort_mid"}
ActiveStates == {"running", "terminating"}

VARIABLES slots, jobState, childAlive, scratchKept

vars == <<slots, jobState, childAlive, scratchKept>>

ActiveJobs == {j \in Jobs : jobState[j] \in ActiveStates}

Init ==
  /\ slots = 0
  /\ jobState = [j \in Jobs |-> "queued"]
  /\ childAlive = [j \in Jobs |-> FALSE]
  /\ scratchKept = [j \in Jobs |-> FALSE]

AcquireAndSpawn(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "queued"
  /\ slots < MaxSlots
  /\ slots' = slots + 1
  /\ jobState' = [jobState EXCEPT ![j] = "running"]
  /\ childAlive' = [childAlive EXCEPT ![j] = TRUE]
  /\ scratchKept' = [scratchKept EXCEPT ![j] = TRUE]

FinishOk(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "running"
  /\ slots' = slots - 1
  /\ jobState' = [jobState EXCEPT ![j] = "done_ok"]
  /\ childAlive' = [childAlive EXCEPT ![j] = FALSE]
  /\ scratchKept' = [scratchKept EXCEPT ![j] = FALSE]

FinishErr(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "running"
  /\ slots' = slots - 1
  /\ jobState' = [jobState EXCEPT ![j] = "done_err"]
  /\ childAlive' = [childAlive EXCEPT ![j] = FALSE]
  /\ UNCHANGED scratchKept

BeginTerminate(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "running"
  /\ jobState' = [jobState EXCEPT ![j] = "terminating"]
  /\ UNCHANGED <<slots, childAlive, scratchKept>>

FinishTimedOut(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "terminating"
  /\ slots' = slots - 1
  /\ jobState' = [jobState EXCEPT ![j] = "done_timeout"]
  /\ childAlive' = [childAlive EXCEPT ![j] = FALSE]
  /\ UNCHANGED scratchKept

FinishAborted(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "terminating"
  /\ slots' = slots - 1
  /\ jobState' = [jobState EXCEPT ![j] = "done_abort_mid"]
  /\ childAlive' = [childAlive EXCEPT ![j] = FALSE]
  /\ UNCHANGED scratchKept

AbortBeforeSpawn(j) ==
  /\ j \in Jobs
  /\ jobState[j] = "queued"
  /\ jobState' = [jobState EXCEPT ![j] = "done_abort_pre"]
  /\ scratchKept' = [scratchKept EXCEPT ![j] = FALSE]
  /\ UNCHANGED <<slots, childAlive>>

Reset ==
  /\ \A j \in Jobs : jobState[j] \in DoneStates
  /\ slots = 0
  /\ slots' = 0
  /\ jobState' = [j \in Jobs |-> "queued"]
  /\ childAlive' = [j \in Jobs |-> FALSE]
  /\ scratchKept' = [j \in Jobs |-> FALSE]

Next ==
  \/ \E j \in Jobs : AcquireAndSpawn(j)
  \/ \E j \in Jobs : FinishOk(j)
  \/ \E j \in Jobs : FinishErr(j)
  \/ \E j \in Jobs : BeginTerminate(j)
  \/ \E j \in Jobs : FinishTimedOut(j)
  \/ \E j \in Jobs : FinishAborted(j)
  \/ \E j \in Jobs : AbortBeforeSpawn(j)
  \/ Reset

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ slots \in 0..MaxSlots
  /\ jobState \in [Jobs -> JobStates]
  /\ childAlive \in [Jobs -> BOOLEAN]
  /\ scratchKept \in [Jobs -> BOOLEAN]

BoundedConcurrency ==
  Cardinality(ActiveJobs) <= MaxSlots

SlotCountMatchesActive ==
  slots = Cardinality(ActiveJobs)

NoOrphanAfterSettle ==
  \A j \in Jobs : jobState[j] \in DoneStates => ~childAlive[j]

ScratchKeptOnSpawnedFailure ==
  \A j \in Jobs : jobState[j] \in SpawnedFailureStates => scratchKept[j]

NoScratchOnPreAbort ==
  \A j \in Jobs : jobState[j] = "done_abort_pre" => ~scratchKept[j]

ScratchRemovedOnSuccess ==
  \A j \in Jobs : jobState[j] = "done_ok" => ~scratchKept[j]

====
