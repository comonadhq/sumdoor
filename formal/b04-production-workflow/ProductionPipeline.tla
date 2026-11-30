---- MODULE ProductionPipeline ----
EXTENDS Naturals

Events == {"push_docs", "push_migrations", "push_code", "dispatch_migrate_pr"}

VARIABLES
  event,
  onMainRef,
  gatesGreen,
  stagingMigrated,
  stagingReadbackOk,
  prodMigrated,
  prodReadbackOk,
  deployedApps,
  tlsVerified,
  secretLeaked

vars == <<
  event,
  onMainRef,
  gatesGreen,
  stagingMigrated,
  stagingReadbackOk,
  prodMigrated,
  prodReadbackOk,
  deployedApps,
  tlsVerified,
  secretLeaked
>>

TypeOK ==
  /\ event \in Events
  /\ onMainRef \in BOOLEAN
  /\ gatesGreen \in BOOLEAN
  /\ stagingMigrated \in BOOLEAN
  /\ stagingReadbackOk \in BOOLEAN
  /\ prodMigrated \in BOOLEAN
  /\ prodReadbackOk \in BOOLEAN
  /\ deployedApps \in BOOLEAN
  /\ tlsVerified \in BOOLEAN
  /\ secretLeaked \in BOOLEAN

Init ==
  /\ event = "push_docs"
  /\ onMainRef = TRUE
  /\ gatesGreen = TRUE
  /\ stagingMigrated = FALSE
  /\ stagingReadbackOk = FALSE
  /\ prodMigrated = FALSE
  /\ prodReadbackOk = FALSE
  /\ deployedApps = FALSE
  /\ tlsVerified = TRUE
  /\ secretLeaked = FALSE

DocsOnlyPush ==
  /\ event' = "push_docs"
  /\ onMainRef' = TRUE
  /\ gatesGreen' \in BOOLEAN
  /\ stagingMigrated' = FALSE
  /\ stagingReadbackOk' = FALSE
  /\ prodMigrated' = FALSE
  /\ prodReadbackOk' = FALSE
  /\ deployedApps' = FALSE
  /\ tlsVerified' = TRUE
  /\ secretLeaked' = FALSE

DispatchMigratePrOk ==
  /\ event' = "dispatch_migrate_pr"
  /\ onMainRef' = TRUE
  /\ gatesGreen' = TRUE
  /\ stagingMigrated' = TRUE
  /\ stagingReadbackOk' = TRUE
  /\ prodMigrated' = TRUE
  /\ prodReadbackOk' = TRUE
  /\ deployedApps' = FALSE
  /\ tlsVerified' = TRUE
  /\ secretLeaked' = FALSE

DispatchMigratePrRefused ==
  /\ event' = "dispatch_migrate_pr"
  /\ onMainRef' \in BOOLEAN
  /\ gatesGreen' \in BOOLEAN
  /\ (~onMainRef' \/ ~gatesGreen')
  /\ stagingMigrated' = FALSE
  /\ stagingReadbackOk' = FALSE
  /\ prodMigrated' = FALSE
  /\ prodReadbackOk' = FALSE
  /\ deployedApps' = FALSE
  /\ tlsVerified' = TRUE
  /\ secretLeaked' = FALSE

PushMigrateStagingFails ==
  /\ event' \in {"push_migrations", "dispatch_migrate_pr"}
  /\ onMainRef' = TRUE
  /\ gatesGreen' = TRUE
  /\ stagingMigrated' = TRUE
  /\ stagingReadbackOk' = FALSE
  /\ prodMigrated' = FALSE
  /\ prodReadbackOk' = FALSE
  /\ deployedApps' = FALSE
  /\ tlsVerified' = TRUE
  /\ secretLeaked' = FALSE

PushMigrateAndDeployOk ==
  /\ event' = "push_migrations"
  /\ onMainRef' = TRUE
  /\ gatesGreen' = TRUE
  /\ stagingMigrated' = TRUE
  /\ stagingReadbackOk' = TRUE
  /\ prodMigrated' = TRUE
  /\ prodReadbackOk' = TRUE
  /\ deployedApps' = TRUE
  /\ tlsVerified' = TRUE
  /\ secretLeaked' = FALSE

PushCodeNoMigrationDeployOk ==
  /\ event' = "push_code"
  /\ onMainRef' = TRUE
  /\ gatesGreen' = TRUE
  /\ stagingMigrated' = FALSE
  /\ stagingReadbackOk' = FALSE
  /\ prodMigrated' = FALSE
  /\ prodReadbackOk' = FALSE
  /\ deployedApps' = TRUE
  /\ tlsVerified' = TRUE
  /\ secretLeaked' = FALSE

Next ==
  \/ DocsOnlyPush
  \/ DispatchMigratePrOk
  \/ DispatchMigratePrRefused
  \/ PushMigrateStagingFails
  \/ PushMigrateAndDeployOk
  \/ PushCodeNoMigrationDeployOk

Spec == Init /\ [][Next]_vars

DocsOnlyNeverDeploys ==
  event = "push_docs" => (~deployedApps /\ ~stagingMigrated /\ ~prodMigrated)

ProdNeverMigratesWithoutStagingReadback ==
  prodMigrated => (stagingMigrated /\ stagingReadbackOk /\ onMainRef /\ gatesGreen)

DispatchNeverDeploys ==
  event = "dispatch_migrate_pr" => ~deployedApps

DeployRequiresGreenGatesAndMain ==
  deployedApps => (onMainRef /\ gatesGreen /\ tlsVerified)

SecretsNeverLeak ==
  ~secretLeaked

====
