------------------------------ MODULE Board ------------------------------
SessionKeys == {"B14/S1", "B14/S2", "B14/S3", "B14/S4", "B14/S5", "B14/S6", "B14/S7", "B14/S8",
 "B15/S1", "B15/S2", "B15/S3", "B15/S4", "B15/S5", "B15/S6", "B15/S7",
 "B16/S1", "B16/S2", "B16/S3", "B16/S4", "B16/S5", "B16/S6", "B16/S7", "B16/S8b", "B16/S8", "B16/S9", "B16/S10", "B16/S11", "B16/S12",
 "B17/S1", "B17/S2", "B17/S3", "B17/S4", "B17/S5", "B17/S6", "B17/S7", "B17/S8", "B17/S9",
 "B18/S1", "B18/S2", "B18/S3", "B18/S4", "B18/S5", "B18/S6", "B18/S7", "B18/S8", "B18/S9",
 "B19/S1", "B19/S2", "B19/S3", "B19/S4", "B19/S4b", "B19/S5", "B19/S5b", "B19/S6", "B19/S7", "B19/S8"}
Shapes == {"all", "missing-scope", "missing-files", "missing-gate", "missing-handoff", "missing-checkpoint", "wrong-admin-layout"}
VARIABLES session, shape, issueBound, preserved, policies, depsDeclared, depsDone, stage, admissible, mode, hostBusy, fixtureReady, fixtureAttempted
vars == <<session, shape, issueBound, preserved, policies, depsDeclared, depsDone, stage, admissible, mode, hostBusy, fixtureReady, fixtureAttempted>>
DocInit == /\ session \in SessionKeys /\ shape \in Shapes
        /\ issueBound \in BOOLEAN /\ preserved \in BOOLEAN /\ policies \in BOOLEAN
        /\ depsDeclared \in BOOLEAN /\ depsDone \in BOOLEAN
        /\ stage = "draft" /\ admissible = FALSE
        /\ mode = "doc" /\ hostBusy = FALSE /\ fixtureReady = TRUE /\ fixtureAttempted = FALSE
FixtureInit == /\ session = "B14/S1" /\ shape = "all"
               /\ issueBound = TRUE /\ preserved = TRUE /\ policies = TRUE
               /\ depsDeclared = TRUE /\ depsDone = TRUE /\ stage = "draft" /\ admissible = FALSE
               /\ mode = "fixture" /\ hostBusy \in BOOLEAN
               /\ fixtureReady = FALSE /\ fixtureAttempted = FALSE
Init == DocInit \/ FixtureInit
Classify == /\ mode = "doc"
            /\ stage = "draft"
            /\ LET complete == shape = "all"
               IN admissible' = (complete /\ issueBound /\ preserved /\ policies /\ depsDeclared)
            /\ stage' = "checked"
            /\ UNCHANGED <<session, shape, issueBound, preserved, policies, depsDeclared, depsDone, mode, hostBusy, fixtureReady, fixtureAttempted>>
Admit == /\ mode = "doc"
            /\ stage = "checked" /\ admissible /\ stage' = "admitted"
         /\ UNCHANGED <<session, shape, issueBound, preserved, policies, depsDeclared, depsDone, admissible, mode, hostBusy, fixtureReady, fixtureAttempted>>
Start == /\ mode = "doc"
            /\ stage = "admitted" /\ depsDone /\ stage' = "implementation"
         /\ UNCHANGED <<session, shape, issueBound, preserved, policies, depsDeclared, depsDone, admissible, mode, hostBusy, fixtureReady, fixtureAttempted>>
PrepareFixture == /\ mode = "fixture" /\ ~fixtureAttempted
                  /\ fixtureAttempted' = TRUE /\ fixtureReady' = TRUE
                  /\ UNCHANGED <<session, shape, issueBound, preserved, policies, depsDeclared, depsDone, stage, admissible, mode, hostBusy>>
Next == PrepareFixture \/ Classify \/ Admit \/ Start \/ UNCHANGED vars
TypeOK == /\ session \in SessionKeys /\ shape \in Shapes
          /\ issueBound \in BOOLEAN /\ preserved \in BOOLEAN /\ policies \in BOOLEAN
          /\ depsDeclared \in BOOLEAN /\ depsDone \in BOOLEAN
          /\ stage \in {"draft", "checked", "admitted", "implementation"} /\ admissible \in BOOLEAN
          /\ mode \in {"doc", "fixture"} /\ hostBusy \in BOOLEAN /\ fixtureReady \in BOOLEAN /\ fixtureAttempted \in BOOLEAN
AdmissionExact == stage # "draft" =>
  (admissible = (shape = "all" /\ issueBound /\ preserved /\ policies /\ depsDeclared))
FullBriefRequired == stage \in {"admitted", "implementation"} => shape = "all"
IssueBound == stage \in {"admitted", "implementation"} => issueBound
HistoryPreserved == stage \in {"admitted", "implementation"} => preserved
PolicyRecorded == stage \in {"admitted", "implementation"} => policies
DependenciesDeclared == stage \in {"admitted", "implementation"} => depsDeclared
PrerequisitesBeforeStart == stage = "implementation" => depsDone
FixtureSetupSucceeds == mode = "fixture" /\ fixtureAttempted => fixtureReady
Spec == Init /\ [][Next]_vars
=============================================================================
