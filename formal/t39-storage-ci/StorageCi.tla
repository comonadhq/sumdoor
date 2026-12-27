---- MODULE StorageCi ----

VARIABLES resets, started, resetDone, serving, setup, ran, job

vars == <<resets, started, resetDone, serving, setup, ran, job>>

TypeOK ==
  /\ resets \in BOOLEAN
  /\ started \in BOOLEAN
  /\ resetDone \in BOOLEAN
  /\ serving \in BOOLEAN
  /\ setup \in {"pending", "confirmed", "failed"}
  /\ ran \in BOOLEAN
  /\ job \in {"pending", "green", "red"}

Init ==
  /\ resets \in BOOLEAN
  /\ started = FALSE
  /\ resetDone = FALSE
  /\ serving = FALSE
  /\ setup = "pending"
  /\ ran = FALSE
  /\ job = "pending"

StartStack ==
  /\ ~started
  /\ started' = TRUE
  /\ serving' \in BOOLEAN
  /\ UNCHANGED <<resets, resetDone, setup, ran, job>>

ResetDatabase ==
  /\ started
  /\ resets
  /\ ~resetDone
  /\ resetDone' = TRUE
  /\ serving' \in BOOLEAN
  /\ UNCHANGED <<resets, started, setup, ran, job>>

ConfirmStorage ==
  /\ started
  /\ setup = "pending"
  /\ resetDone = resets
  /\ serving
  /\ setup' = "confirmed"
  /\ UNCHANGED <<resets, started, resetDone, serving, ran, job>>

RefuseStorage ==
  /\ started
  /\ setup = "pending"
  /\ resetDone = resets
  /\ ~serving
  /\ setup' = "failed"
  /\ UNCHANGED <<resets, started, resetDone, serving, ran, job>>

RunTests ==
  /\ setup # "pending"
  /\ resetDone = resets
  /\ ~ran
  /\ ran' = TRUE
  /\ UNCHANGED <<resets, started, resetDone, serving, setup, job>>

FinishJob ==
  /\ ran
  /\ job = "pending"
  /\ job' = IF setup = "confirmed" THEN "green" ELSE "red"
  /\ UNCHANGED <<resets, started, resetDone, serving, setup, ran>>

Finished ==
  /\ job # "pending"
  /\ UNCHANGED vars

Next ==
  \/ StartStack
  \/ ResetDatabase
  \/ ConfirmStorage
  \/ RefuseStorage
  \/ RunTests
  \/ FinishJob
  \/ Finished

Spec == Init /\ [][Next]_vars

GreenJobHadStorage ==
  job = "green" => serving

FailedSetupNeverGreen ==
  setup = "failed" => job # "green"

====
