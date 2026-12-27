---- MODULE RuntimeDeps ----
EXTENDS Naturals

VARIABLES runtimeFile, valueImport, externalPkg, declaredRuntime, declaredDevOnly, parseValid, admitted

vars == <<runtimeFile, valueImport, externalPkg, declaredRuntime, declaredDevOnly, parseValid, admitted>>

TypeOK ==
  /\ runtimeFile \in BOOLEAN
  /\ valueImport \in BOOLEAN
  /\ externalPkg \in BOOLEAN
  /\ declaredRuntime \in BOOLEAN
  /\ declaredDevOnly \in BOOLEAN
  /\ parseValid \in BOOLEAN
  /\ admitted \in BOOLEAN

Init ==
  /\ runtimeFile = TRUE
  /\ valueImport = TRUE
  /\ externalPkg = TRUE
  /\ declaredRuntime = TRUE
  /\ declaredDevOnly = FALSE
  /\ parseValid = TRUE
  /\ admitted = TRUE

AdmitSafeRuntimeImport ==
  /\ parseValid' = TRUE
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
  /\ ~(runtimeFile' /\ valueImport' /\ externalPkg')
  /\ declaredRuntime' \in BOOLEAN
  /\ declaredDevOnly' \in BOOLEAN
  /\ ~(declaredRuntime' /\ declaredDevOnly')
  /\ admitted' = TRUE

RejectDevOnlyImport ==
  /\ parseValid' = TRUE
  /\ runtimeFile' = TRUE
  /\ valueImport' = TRUE
  /\ externalPkg' = TRUE
  /\ declaredRuntime' = FALSE
  /\ declaredDevOnly' = TRUE
  /\ admitted' = FALSE

RejectUndeclaredImport ==
  /\ parseValid' = TRUE
  /\ runtimeFile' = TRUE
  /\ valueImport' = TRUE
  /\ externalPkg' = TRUE
  /\ declaredRuntime' = FALSE
  /\ declaredDevOnly' = FALSE
  /\ admitted' = FALSE

RejectParseOrManifestFailure ==
  /\ parseValid' = FALSE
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
  \/ RejectParseOrManifestFailure

Spec == Init /\ [][Next]_vars

DevOnlyRuntimeImportNeverAdmitted ==
  (runtimeFile /\ valueImport /\ externalPkg /\ declaredDevOnly) => ~admitted

UndeclaredRuntimeImportNeverAdmitted ==
  (runtimeFile /\ valueImport /\ externalPkg /\ ~declaredRuntime /\ ~declaredDevOnly) => ~admitted

ParseFailureNeverAdmitted ==
  (~parseValid) => ~admitted

AdmittedRuntimeImportDeclared ==
  (admitted /\ runtimeFile /\ valueImport /\ externalPkg) => (parseValid /\ declaredRuntime)

====
