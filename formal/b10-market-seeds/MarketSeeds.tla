---- MODULE MarketSeeds ----
EXTENDS Naturals

Keys == {"taxes", "council-tax"}
Facts == {1, 2}
Rows == 0..2
Scopes == {"global", "space"}
SpaceRows == [k \in Keys |-> IF k = "taxes" THEN 2 ELSE 0]

VARIABLES
  reference,
  verified,
  seedFiles,
  newestMigration,
  admitted,
  database,
  deployed

vars == <<reference, verified, seedFiles, newestMigration, admitted, database, deployed>>

Generated == [k \in Keys |-> IF k \in verified THEN reference[k] ELSE 0]

Load(db, seed) == [k \in Keys |-> IF seed[k] = 0 THEN db[k] ELSE seed[k]]

TypeOK ==
  /\ reference \in [Keys -> Facts]
  /\ verified \subseteq Keys
  /\ seedFiles \in [Keys -> Rows]
  /\ newestMigration \in [Keys -> Rows]
  /\ admitted \in BOOLEAN
  /\ database \in [Scopes -> [Keys -> Rows]]
  /\ deployed \in BOOLEAN

AdmittedOutputsEqualReference ==
  admitted => /\ seedFiles = Generated
              /\ newestMigration = Generated

DeployedRowsEqualReference == deployed => database["global"] = Generated

ReloadChangesNoRow == deployed => Load(database["global"], newestMigration) = database["global"]

UnverifiedNeverSeeded == \A k \in Keys: database["global"][k] # 0 => k \in verified

SpaceRowUntouched == database["space"] = SpaceRows

Init ==
  /\ reference = [k \in Keys |-> 1]
  /\ verified = {"taxes"}
  /\ seedFiles = [k \in Keys |-> 0]
  /\ newestMigration = [k \in Keys |-> 0]
  /\ admitted = FALSE
  /\ database = [s \in Scopes |-> IF s = "space" THEN SpaceRows ELSE [k \in Keys |-> 0]]
  /\ deployed = FALSE

EditReference(k, fact) ==
  /\ reference' = [reference EXCEPT ![k] = fact]
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<verified, seedFiles, newestMigration, database>>

VerifyRecord(k) ==
  /\ verified' = verified \cup {k}
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<reference, seedFiles, newestMigration, database>>

WriteSeedFilesOnly ==
  /\ seedFiles' = Generated
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<reference, verified, newestMigration, database>>

WriteSeed ==
  /\ seedFiles' = Generated
  /\ newestMigration' = Generated
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<reference, verified, database>>

CheckDrift ==
  /\ admitted' = (seedFiles = Generated /\ newestMigration = Generated)
  /\ UNCHANGED <<reference, verified, seedFiles, newestMigration, database, deployed>>

ApplyMigration ==
  /\ admitted
  /\ database' = [s \in Scopes |->
       IF s \in {"global"} THEN Load(database[s], newestMigration) ELSE database[s]]
  /\ deployed' = TRUE
  /\ UNCHANGED <<reference, verified, seedFiles, newestMigration, admitted>>

Next ==
  \/ \E k \in Keys, fact \in Facts: EditReference(k, fact)
  \/ \E k \in Keys: VerifyRecord(k)
  \/ WriteSeedFilesOnly
  \/ WriteSeed
  \/ CheckDrift
  \/ ApplyMigration

Spec == Init /\ [][Next]_vars

====
