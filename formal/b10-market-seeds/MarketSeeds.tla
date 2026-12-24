---- MODULE MarketSeeds ----
EXTENDS Naturals

Keys == {"taxes", "council-tax"}
Facts == {1, 2}
Rows == 0..2

VARIABLES
  reference,
  verified,
  seedFiles,
  newestMigration,
  admitted,
  database,
  deployed,
  spaceRow

vars == <<reference, verified, seedFiles, newestMigration, admitted, database, deployed, spaceRow>>

Generated == [k \in Keys |-> IF k \in verified THEN reference[k] ELSE 0]

Load(db, seed) == [k \in Keys |-> IF seed[k] = 0 THEN db[k] ELSE seed[k]]

TypeOK ==
  /\ reference \in [Keys -> Facts]
  /\ verified \subseteq Keys
  /\ seedFiles \in [Keys -> Rows]
  /\ newestMigration \in [Keys -> Rows]
  /\ admitted \in BOOLEAN
  /\ database \in [Keys -> Rows]
  /\ deployed \in BOOLEAN
  /\ spaceRow \in Facts

AdmittedOutputsEqualReference ==
  admitted => /\ seedFiles = Generated
              /\ newestMigration = Generated

DeployedRowsEqualReference == deployed => database = Generated

ReloadChangesNoRow == deployed => Load(database, seedFiles) = database

UnverifiedNeverSeeded == \A k \in Keys: database[k] # 0 => k \in verified

SpaceRowUntouched == spaceRow = 1

Init ==
  /\ reference = [k \in Keys |-> 1]
  /\ verified = {"taxes"}
  /\ seedFiles = [k \in Keys |-> 0]
  /\ newestMigration = [k \in Keys |-> 0]
  /\ admitted = FALSE
  /\ database = [k \in Keys |-> 0]
  /\ deployed = FALSE
  /\ spaceRow = 1

EditReference(k, fact) ==
  /\ reference' = [reference EXCEPT ![k] = fact]
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<verified, seedFiles, newestMigration, database, spaceRow>>

VerifyRecord(k) ==
  /\ verified' = verified \cup {k}
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<reference, seedFiles, newestMigration, database, spaceRow>>

WriteSeedFilesOnly ==
  /\ seedFiles' = Generated
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<reference, verified, newestMigration, database, spaceRow>>

WriteSeed ==
  /\ seedFiles' = Generated
  /\ newestMigration' = Generated
  /\ admitted' = FALSE
  /\ deployed' = FALSE
  /\ UNCHANGED <<reference, verified, database, spaceRow>>

CheckDrift ==
  /\ admitted' = (seedFiles = Generated /\ newestMigration = Generated)
  /\ UNCHANGED <<reference, verified, seedFiles, newestMigration, database, deployed, spaceRow>>

ApplyMigration ==
  /\ admitted
  /\ database' = Load(database, newestMigration)
  /\ deployed' = TRUE
  /\ UNCHANGED <<reference, verified, seedFiles, newestMigration, admitted, spaceRow>>

Next ==
  \/ \E k \in Keys, fact \in Facts: EditReference(k, fact)
  \/ \E k \in Keys: VerifyRecord(k)
  \/ WriteSeedFilesOnly
  \/ WriteSeed
  \/ CheckDrift
  \/ ApplyMigration

Spec == Init /\ [][Next]_vars

====
