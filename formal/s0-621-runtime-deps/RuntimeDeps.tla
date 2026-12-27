---- MODULE RuntimeDeps ----
EXTENDS Naturals

VARIABLES runtimeFile, valueImport, externalPkg, declaredRuntime, declaredDevOnly, parseValid, specifierResolved, admitted

vars == <<runtimeFile, valueImport, externalPkg, declaredRuntime, declaredDevOnly, parseValid, specifierResolved, admitted>>

TypeOK ==
  /\ runtimeFile \in BOOLEAN
  /\ valueImport \in BOOLEAN
  /\ externalPkg \in BOOLEAN
  /\ declaredRuntime \in BOOLEAN
  /\ declaredDevOnly \in BOOLEAN
  /\ parseValid \in BOOLEAN
  /\ specifierResolved \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ runtimeFile = TRUE
  /\ valueImport = TRUE
  /\ externalPkg = TRUE
  /\ declaredRuntime = TRUE
  /\ declaredDevOnly = FALSE
  /\ parseValid = TRUE
  /\ specifierResolved = TRUE
  /\ admitted = TRUE

AdmitSafeRuntimeImport ==
  /\ parseValid' = TRUE
  /\ specifierResolved' = TRUE
  /\ runtimeFile' = TRUE
  /\ valueImport' = TRUE
  /\ externalPkg' = TRUE
  /\ declaredRuntime' = TRUE
  /\ declaredDevOnly' = FALSE
  /\ admitted' = TRUE

AdmitNonRuntimeOrLocal ==
  /\ parseValid' = TRUE
  /\ runtimeFile' \in BOOLEAN
  /\ valueImport' \in BOOLEAN
  /\ externalPkg' \in BOOLEAN
  /\ specifierResolved' \in BOOLEAN
  /\ ~(runtimeFile' /\ valueImport' /\ externalPkg')
  /\ (runtimeFile' /\ valueImport') => specifierResolved'
  /\ declaredRuntime' \in BOOLEAN
  /\ declaredDevOnly' \in BOOLEAN
  /\ ~(declaredRuntime' /\ declaredDevOnly')
  /\ admitted' = TRUE

RejectDevOnlyImport ==
  /\ parseValid' = TRUE
  /\ specifierResolved' = TRUE
  /\ runtimeFile' = TRUE
  /\ valueImport' = TRUE
  /\ externalPkg' = TRUE
  /\ declaredRuntime' = FALSE
  /\ declaredDevOnly' = TRUE
  /\ admitted' = FALSE

RejectUndeclaredImport ==
  /\ parseValid' = TRUE
  /\ specifierResolved' = TRUE
  /\ runtimeFile' = TRUE
  /\ valueImport' = TRUE
  /\ externalPkg' = TRUE
  /\ declaredRuntime' = FALSE
  /\ declaredDevOnly' = FALSE
  /\ admitted' = FALSE

RejectUnresolvableDynamicImport ==
  /\ parseValid' = TRUE
  /\ specifierResolved' = FALSE
  /\ runtimeFile' = TRUE
  /\ valueImport' = TRUE
  /\ externalPkg' \in BOOLEAN
  /\ declaredRuntime' \in BOOLEAN
  /\ declaredDevOnly' \in BOOLEAN
  /\ ~(declaredRuntime' /\ declaredDevOnly')
  /\ admitted' = FALSE

RejectParseOrManifestFailure ==
  /\ parseValid' = FALSE
  /\ specifierResolved' \in BOOLEAN
  /\ runtimeFile' \in BOOLEAN
  /\ valueImport' \in BOOLEAN
  /\ externalPkg' \in BOOLEAN
  /\ declaredRuntime' \in BOOLEAN
  /\ declaredDevOnly' \in BOOLEAN
  /\ ~(declaredRuntime' /\ declaredDevOnly')
  /\ admitted' = FALSE

Next ==
  \/ AdmitSafeRuntimeImport
  \/ AdmitNonRuntimeOrLocal
  \/ RejectDevOnlyImport
  \/ RejectUndeclaredImport
  \/ RejectUnresolvableDynamicImport
  \/ RejectParseOrManifestFailure

Spec == Init /\ [][Next]_vars

DevOnlyRuntimeImportNeverAdmitted ==
  (runtimeFile /\ valueImport /\ externalPkg /\ declaredDevOnly) => ~admitted

UndeclaredRuntimeImportNeverAdmitted ==
  (runtimeFile /\ valueImport /\ externalPkg /\ ~declaredRuntime /\ ~declaredDevOnly) => ~admitted

UnresolvableDynamicImportNeverAdmitted ==
  (runtimeFile /\ valueImport /\ ~specifierResolved) => ~admitted

ParseFailureNeverAdmitted ==
  (~parseValid) => ~admitted

AdmittedRuntimeImportDeclared ==
  (admitted /\ runtimeFile /\ valueImport /\ externalPkg) => (parseValid /\ specifierResolved /\ declaredRuntime)

====
