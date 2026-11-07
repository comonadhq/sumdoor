-------------------------- MODULE CodeGates --------------------------
VARIABLES privacy, context, reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered
baseVars == <<reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
vars == <<baseVars, context, privacy>>
Runtimes == {"bun", "next", "bundled"}
Nodes == {"entry", "middle", "fixture", "unused"}
RuntimeEdges(node) == IF node = "entry" THEN {"middle"}
                      ELSE IF node = "middle" THEN {"fixture"}
                      ELSE IF node = "fixture" THEN {"entry"} ELSE {}
ContextReady == checked /\ schemaChecked /\ closureChecked /\ allocated
ContextInit ==
  { [phase |-> 0, ending |-> choice[1], continuation |-> choice[2], target |-> choice[3],
     mayImplicit |-> choice[4], lastEnding |-> choice[5], unknownSession |-> choice[6], settingScope |-> choice[7], changed |-> FALSE, converted |-> FALSE, opaqueApplied |-> FALSE,
     scanState |-> "active", scanSession |-> "private", scanSnapshot |-> "public", scanLocal |-> "none",
     dbActive |-> TRUE, dbSession |-> "private", dbSnapshot |-> "public", dbLocal |-> "none"]
    : choice \in ({"commit", "rollback"} \X {"chain", "final", "unknown"} \X {"public", "private"}
                   \X BOOLEAN \X {"commit", "rollback"} \X {"public", "private"} \X {"session", "local"}) }
ContextBoundary ==
  /\ ContextReady
  /\ context.phase = 0
  /\ context' = IF context.continuation = "unknown"
       THEN [context EXCEPT !.phase = 1, !.scanState = "unknown", !.scanSession = "unknown",
             !.scanSnapshot = "unknown", !.scanLocal = "none", !.dbActive = context.mayImplicit,
             !.dbSession = context.unknownSession, !.dbSnapshot = context.unknownSession, !.dbLocal = "none"]
       ELSE LET postSession == IF context.ending = "rollback" THEN context.dbSnapshot ELSE context.dbSession
                scannedSession == IF context.ending = "rollback" THEN context.scanSnapshot ELSE context.scanSession
            IN [context EXCEPT !.phase = 1,
                !.scanState = IF context.continuation = "chain" THEN "active" ELSE "idle",
                !.scanSession = scannedSession, !.scanSnapshot = scannedSession, !.scanLocal = "none",
                !.dbActive = (context.continuation = "chain"), !.dbSession = postSession,
                !.dbSnapshot = postSession, !.dbLocal = "none"]
  /\ UNCHANGED <<baseVars, privacy>>


ContextOpaque ==
  /\ ContextReady
  /\ context.phase = 1 /\ ~context.opaqueApplied /\ ~context.changed /\ ~context.converted
  /\ LET referenceActive == context.dbActive \/ (context.continuation = "final" /\ context.mayImplicit)
     IN context' = [context EXCEPT !.opaqueApplied = TRUE,
          !.scanSession = "unknown", !.scanLocal = "none",
          !.dbActive = referenceActive,
          !.dbSnapshot = IF ~context.dbActive /\ referenceActive THEN context.dbSession ELSE context.dbSnapshot,
          !.dbSession = IF context.settingScope = "session" THEN context.target ELSE context.dbSession,
          !.dbLocal = IF context.settingScope = "session" THEN "none"
                     ELSE IF referenceActive THEN context.target ELSE context.dbLocal]
  /\ UNCHANGED <<baseVars, privacy>>
ContextSetting ==
  /\ ContextReady
  /\ context.phase = 1 /\ context.continuation = "final" /\ ~context.changed
  /\ LET referenceActive == context.dbActive \/ context.mayImplicit
     IN context' = [context EXCEPT !.changed = TRUE,
          !.scanState = IF context.scanState = "idle" THEN "unknown" ELSE context.scanState,
          !.scanSession = IF context.settingScope = "session" THEN context.target ELSE context.scanSession,
          !.scanLocal = IF context.settingScope = "session" THEN "none"
                       ELSE IF context.scanState = "active" THEN context.target ELSE "unknown",
          !.dbActive = referenceActive,
          !.dbSnapshot = IF ~context.dbActive /\ referenceActive THEN context.dbSession ELSE context.dbSnapshot,
          !.dbSession = IF context.settingScope = "session" THEN context.target ELSE context.dbSession,
          !.dbLocal = IF context.settingScope = "session" THEN "none"
                     ELSE IF referenceActive THEN context.target ELSE context.dbLocal]
  /\ UNCHANGED <<baseVars, privacy>>
ContextBegin ==
  /\ ContextReady
  /\ context.phase = 1 /\ context.changed /\ ~context.converted
  /\ context' = [context EXCEPT !.converted = TRUE,
       !.scanState = "active",
       !.scanSnapshot = IF context.scanState = "idle" THEN context.scanSession
                       ELSE IF context.scanState = "unknown" THEN "unknown" ELSE context.scanSnapshot,
       !.scanLocal = IF context.scanState = "idle" THEN "none" ELSE context.scanLocal,
       !.dbActive = TRUE,
       !.dbSnapshot = IF context.dbActive THEN context.dbSnapshot ELSE context.dbSession]
  /\ UNCHANGED <<baseVars, privacy>>
ContextLocal ==
  /\ ContextReady
  /\ context.phase = 1
  /\ LET referenceActive == context.dbActive \/ (context.continuation = "final" /\ context.mayImplicit)
     IN context' = [context EXCEPT !.phase = 2,
          !.scanLocal = IF context.scanState = "active" THEN context.target ELSE "unknown",
          !.dbActive = referenceActive,
          !.dbSnapshot = IF ~context.dbActive /\ referenceActive THEN context.dbSession ELSE context.dbSnapshot,
          !.dbLocal = IF referenceActive THEN context.target ELSE "none"]
  /\ UNCHANGED <<baseVars, privacy>>
ContextFinal ==
  /\ ContextReady
  /\ (context.phase = 2 \/ (context.phase = 1 /\ context.changed))
  /\ context' = [context EXCEPT !.phase = 3, !.scanState = "idle", !.scanLocal = "none",
       !.scanSession = IF context.lastEnding = "rollback" /\ context.scanState # "idle"
                      THEN IF context.scanState = "active" THEN context.scanSnapshot ELSE "unknown"
                      ELSE context.scanSession,
       !.dbActive = FALSE, !.dbLocal = "none",
       !.dbSession = IF context.lastEnding = "rollback" /\ context.dbActive THEN context.dbSnapshot ELSE context.dbSession]
  /\ UNCHANGED <<baseVars, privacy>>
ContextType ==
  /\ context.phase \in {0, 1, 2, 3}
  /\ context.opaqueApplied \in BOOLEAN
  /\ context.changed \in BOOLEAN
  /\ context.converted \in BOOLEAN
  /\ context.settingScope \in {"session", "local"}
  /\ context.ending \in {"commit", "rollback"}
  /\ context.continuation \in {"chain", "final", "unknown"}
  /\ context.target \in {"public", "private"}
  /\ context.mayImplicit \in BOOLEAN
  /\ context.lastEnding \in {"commit", "rollback"}
  /\ context.unknownSession \in {"public", "private"}
  /\ context.scanState \in {"idle", "active", "unknown"}
  /\ context.scanSession \in {"public", "private", "unknown"}
  /\ context.scanSnapshot \in {"public", "private", "unknown"}
  /\ context.scanLocal \in {"none", "public", "private", "unknown"}
  /\ context.dbActive \in BOOLEAN
  /\ context.dbSession \in {"public", "private"}
  /\ context.dbSnapshot \in {"public", "private"}
  /\ context.dbLocal \in {"none", "public", "private"}
ScannedSchema == IF context.scanLocal = "none" THEN context.scanSession ELSE context.scanLocal
ReferenceSchema == IF context.dbLocal = "none" THEN context.dbSession ELSE context.dbLocal
RetentionContextSound == ScannedSchema = "unknown" \/ ScannedSchema = ReferenceSchema
ChainedContextExact == context.phase = 2 /\ context.continuation = "chain" => ScannedSchema = context.target

PrivacyReady == ContextReady /\ context.phase = 3
WrappedPrivacyOwners == {"optional-owner", "nonnull-owner", "nonnull-target", "optional-element-owner", "wrapped-logical-assignment", "nested-nonnull-owner"}
LiteralPrivacyOwners == {"nonnull-variable-literal", "nonnull-property-literal", "nonnull-assignment-literal", "nested-literal-owner"}
PrivacyOwners == {"member", "direct", "quoted-assignment", "alias-assignment", "wrapped-assignment", "alias-mutation", "identifier-assignment", "identifier-mutation"} \cup WrappedPrivacyOwners \cup LiteralPrivacyOwners
PrivacyKeys == {"identifier", "quoted", "computed", "constant", "unresolved", "benign"}
BinaryOperators == {"comparison", "coalescing", "assignment", "logical-assignment"}
AssignmentOperators == {"assignment", "logical-assignment"}
BinaryClassify ==
  /\ PrivacyReady /\ ~privacy.binaryChecked
  /\ privacy' = [privacy EXCEPT !.binaryChecked = TRUE, !.binaryWrites = {operator \in BinaryOperators : operator \in AssignmentOperators}]
  /\ UNCHANGED <<baseVars, context>>
EnvironmentReceivers == {"direct", "copied", "shadowed", "unsupported", "unrelated", "lookalike"}
EnvironmentNames == {"DATABASE_URL", "DATABASE_URL$", "DATABASE_URLé", "DATABASE_URL.part", "CI", "UNLISTED_KEY"}
EnvironmentCases == EnvironmentReceivers \X {"vercel", "api"} \X EnvironmentNames
ExpectedEnvironmentRead(input) ==
  IF input[1] \in {"direct", "copied"} THEN input[3]
  ELSE IF input[1] \in {"shadowed", "unsupported"} THEN "<dynamic>" ELSE "<absent>"
EnvironmentPolicy(runtime, name) ==
  IF name \in {"<absent>", "CI"} THEN "none"
  ELSE IF name = "<dynamic>" THEN "unlisted"
  ELSE IF runtime = "vercel" /\ name \in {"DATABASE_URL", "DATABASE_URL$", "DATABASE_URLé", "DATABASE_URL.part"} THEN "forbidden"
  ELSE IF name = "DATABASE_URL" THEN "none" ELSE "unlisted"
AuthenticEnvironmentPaths == {<<"process", "env">>, <<"Bun", "env">>, <<"globalThis", "process", "env">>, <<"globalThis", "Bun", "env">>}
DotContainingEnvironmentPaths == {<<"globalThis", "process.env">>, <<"globalThis", "Bun.env">>}
EnvironmentOriginInputs == (AuthenticEnvironmentPaths \cup DotContainingEnvironmentPaths \cup {<<"cache", "env">>}) \X {"ambient", "shadowed"} \X {"direct", "copied"}
ModelApiFamilies == {"files", "batches"}
ModelApiOperations == {"create", "upload", "retrieve", "list", "delete"}
DottedModelApiPaths == {<<"local", "files.create">>, <<"local", "batches.create">>, <<"local", "client.files.create">>, <<"local", "client.files", "create">>}
OpaqueModelApiTargets == {
  <<<<"<computed>", "files", "create">>, TRUE>>,
  <<<<"<opaque>", "files", "create">>, TRUE>>,
  <<<<"<optional>", "files", "list">>, TRUE>>,
  <<<<"<nonnull>", "files", "retrieve">>, TRUE>>,
  <<<<"<literal>", "batches", "delete">>, TRUE>>,
  <<<<"<wrapped>", "batches", "upload">>, TRUE>>,
  <<<<"<opaque>", "files.create">>, FALSE>>,
  <<<<"<computed>", "client.files", "create">>, FALSE>>,
  <<<<"<opaque>", "files", "get">>, FALSE>>,
  <<<<"<opaque>", "<unknown>", "create">>, FALSE>>,
  <<<<"<opaque>", "files", "<unknown>">>, FALSE>>}
ModelApiTargets == {<<<<"client", "files", "create">>, TRUE>>, <<<<"client", "files", "upload">>, TRUE>>, <<<<"client", "files", "retrieve">>, TRUE>>, <<<<"client", "files", "list">>, TRUE>>, <<<<"client", "files", "delete">>, TRUE>>, <<<<"client", "batches", "create">>, TRUE>>, <<<<"client", "batches", "upload">>, TRUE>>, <<<<"client", "batches", "retrieve">>, TRUE>>, <<<<"client", "batches", "list">>, TRUE>>, <<<<"client", "batches", "delete">>, TRUE>>, <<<<"local", "files.create">>, FALSE>>, <<<<"local", "batches.create">>, FALSE>>, <<<<"local", "client.files.create">>, FALSE>>, <<<<"local", "client.files", "create">>, FALSE>>, <<<<"local", "files_create">>, FALSE>>, <<<<"root", "root.path", "files", "create">>, TRUE>>} \cup OpaqueModelApiTargets
ModelApiSuffix(components) ==
  IF 4 \in DOMAIN components THEN <<components[3], components[4]>>
  ELSE IF 3 \in DOMAIN components THEN <<components[2], components[3]>>
  ELSE IF 2 \in DOMAIN components THEN <<components[1], components[2]>> ELSE <<"", "">>
EnvironmentClassify ==
  /\ PrivacyReady /\ privacy.binaryChecked /\ ~privacy.environment.checked
  /\ LET apiObservations == [target \in ModelApiTargets |->
         LET apiPrefixPartsRetained == TRUE
             components == IF apiPrefixPartsRetained \/ target \notin OpaqueModelApiTargets THEN target[1] ELSE <<>>
             suffix == ModelApiSuffix(components)
             flattenedComponentsRefuse == FALSE
         IN (suffix[1] \in ModelApiFamilies /\ suffix[2] \in ModelApiOperations)
            \/ (flattenedComponentsRefuse /\ components \in DottedModelApiPaths)]
         originObservations == [origin \in EnvironmentOriginInputs |->
         LET components == origin[1]
             authenticPath == components \in AuthenticEnvironmentPaths
         IN authenticPath /\ origin[2] = "ambient"]
         observed == [input \in EnvironmentCases |->
         LET receiver == input[1]
             name == input[3]
             directKeyDiscovered == TRUE
         IN IF receiver = "direct" THEN IF directKeyDiscovered THEN name ELSE "<absent>"
            ELSE IF receiver = "copied" THEN name
            ELSE IF receiver \in {"shadowed", "unsupported"} THEN "<dynamic>" ELSE "<absent>"]
     IN privacy' = [privacy EXCEPT !.environment = [checked |-> TRUE,
          apiOrdinaryAllowed |-> \A target \in ModelApiTargets : ~target[2] => ~apiObservations[target],
          apiForbiddenRefused |-> \A target \in ModelApiTargets : target[2] => apiObservations[target],
          authenticOrigins |-> \A origin \in EnvironmentOriginInputs : originObservations[origin] = (origin[1] \in AuthenticEnvironmentPaths /\ origin[2] = "ambient"),
          exactNames |-> \A input \in EnvironmentCases : observed[input] = ExpectedEnvironmentRead(input),
          exactPolicy |-> \A input \in EnvironmentCases : EnvironmentPolicy(input[2], observed[input]) = EnvironmentPolicy(input[2], ExpectedEnvironmentRead(input))]]
  /\ UNCHANGED <<baseVars, context>>

RetentionCases == {"timed", "space_life", "global", "revoked-two", "revoked-three"}
                  \X {"none", "path"} \X {"none", "path", "other"}
                  \X BOOLEAN \X BOOLEAN \X BOOLEAN \X {"complete", "unsupported"}
RetentionExpected(input) == input[7] = "complete" /\ input[2] = input[3]
                            /\ input[4] /\ input[5] = input[6]
RetentionClassifyOutcome(objectsRetained) ==
  LET observed == [input \in RetentionCases |->
           input[7] = "complete" /\ (IF objectsRetained THEN input[2] ELSE "none") = input[3]
             /\ input[4] /\ input[5] = input[6]]
  IN [checked |-> TRUE,
          exact |-> \A input \in RetentionCases : observed[input] = RetentionExpected(input),
          matchingAllowed |-> \A input \in RetentionCases : RetentionExpected(input) => observed[input],
          unsupportedRefused |-> \A input \in RetentionCases : input[7] = "unsupported" => ~observed[input]]
RetentionClassifyValues == [choice \in BOOLEAN |-> RetentionClassifyOutcome(choice)]

RetentionClassify ==
  /\ PrivacyReady /\ privacy.environment.checked /\ ~privacy.retention.checked
  /\ LET objectsRetained == TRUE
     IN privacy' = [privacy EXCEPT !.retention = RetentionClassifyValues[objectsRetained]]
  /\ UNCHANGED <<baseVars, context>>

WrapperMethods == {"select", "insert", "update", "delete", "execute"}
WrapperForms == {"direct", "element", "optional-member", "optional-element", "optional-call", "nonnull", "factory-nonnull", "nested-nonnull", "wrapped"}
UnsupportedWrapperForms == {"optional-member", "optional-element", "nonnull", "factory-nonnull", "nested-nonnull"}
WrapperInputs == ({"jobs", "api"} \X (WrapperMethods \cup {"get"}) \X WrapperForms)
                 \cup ({"jobs", "api"} \X {"select", "get"} \X {"free"})
WrapperExpected(input) == input[1] = "jobs" /\ input[2] \in WrapperMethods /\ input[3] # "free"
WrapperClassifyOutcome(unsupportedNamesRetained) ==
  LET names == [input \in WrapperInputs |->
           IF input[3] = "free" \/ (~unsupportedNamesRetained /\ input[3] \in UnsupportedWrapperForms)
           THEN "none" ELSE input[2]]
         refused == [input \in WrapperInputs |-> input[1] = "jobs" /\ names[input] \in WrapperMethods]
  IN [checked |-> TRUE,
          namesExact |-> \A input \in WrapperInputs : names[input] = (IF input[3] = "free" THEN "none" ELSE input[2]),
          databaseRefused |-> \A input \in WrapperInputs : WrapperExpected(input) => refused[input],
          ordinaryAllowed |-> \A input \in WrapperInputs : ~WrapperExpected(input) => ~refused[input]]
WrapperClassifyValues == [choice \in BOOLEAN |-> WrapperClassifyOutcome(choice)]

WrapperClassify ==
  /\ PrivacyReady /\ privacy.retention.checked /\ ~privacy.wrapper.checked
  /\ LET unsupportedNamesRetained == TRUE
     IN privacy' = [privacy EXCEPT !.wrapper = WrapperClassifyValues[unsupportedNamesRetained]]
  /\ UNCHANGED <<baseVars, context>>

QuerySyntaxes == {"static", "optional-member", "nonnull", "computed-unknown", "optional-call"}
QueryCases == {input \in (BOOLEAN \X BOOLEAN \X BOOLEAN \X QuerySyntaxes \X {"known", "unknown", "other"} \X {"supported", "unsupported"}) :
                IF input[5] = "unknown" THEN input[4] \in {"optional-member", "nonnull", "computed-unknown"}
                ELSE input[4] # "computed-unknown"}
QueryCandidateExpected(input) == input[5] \in {"known", "unknown"} /\ (input[1] \/ input[2] \/ input[3])
QueryUnsupported(input) == input[4] # "static" \/ input[6] = "unsupported"
QueryClassifyOutcome(unsupportedReceiverRetained) ==
  LET candidates == [input \in QueryCases |->
           input[5] \in {"known", "unknown"} /\
             ((input[1] /\ (unsupportedReceiverRetained \/ input[4] \notin {"optional-member", "nonnull", "computed-unknown"})) \/ input[2] \/ input[3])]
         refused == [input \in QueryCases |-> candidates[input] /\ QueryUnsupported(input)]
  IN [checked |-> TRUE,
          discoveryExact |-> \A input \in QueryCases : candidates[input] = QueryCandidateExpected(input),
          unsupportedRefused |-> \A input \in QueryCases : QueryCandidateExpected(input) /\ QueryUnsupported(input) => refused[input],
          unrelatedAllowed |-> \A input \in QueryCases : ~QueryCandidateExpected(input) => ~refused[input]]
QueryClassifyValues == [choice \in BOOLEAN |-> QueryClassifyOutcome(choice)]

QueryClassify ==
  /\ PrivacyReady /\ privacy.wrapper.checked /\ ~privacy.query.checked
  /\ LET unsupportedReceiverRetained == TRUE
     IN privacy' = [privacy EXCEPT !.query = QueryClassifyValues[unsupportedReceiverRetained]]
  /\ UNCHANGED <<baseVars, context>>

KnownReferencePart(name) == [kind |-> "known", name |-> name]
ReferenceGap == [kind |-> "gap", name |-> ""]
ReferenceCases == {
  [parts |-> <<KnownReferencePart("db"), KnownReferencePart("client")>>, receiver |-> TRUE, final |-> KnownReferencePart("client")],
  [parts |-> <<KnownReferencePart("db"), ReferenceGap>>, receiver |-> TRUE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("db"), ReferenceGap, ReferenceGap>>, receiver |-> TRUE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("holder"), ReferenceGap, KnownReferencePart("db")>>, receiver |-> TRUE, final |-> KnownReferencePart("db")],
  [parts |-> <<KnownReferencePart("catalogue"), ReferenceGap, KnownReferencePart("fxRates")>>, receiver |-> FALSE, final |-> KnownReferencePart("fxRates")],
  [parts |-> <<KnownReferencePart("fxRates"), ReferenceGap>>, receiver |-> FALSE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("local"), KnownReferencePart("db.client"), ReferenceGap>>, receiver |-> FALSE, final |-> ReferenceGap],
  [parts |-> <<ReferenceGap, ReferenceGap>>, receiver |-> FALSE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("cache"), ReferenceGap>>, receiver |-> FALSE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("database"), ReferenceGap>>, receiver |-> TRUE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("Db"), ReferenceGap>>, receiver |-> TRUE, final |-> ReferenceGap],
  [parts |-> <<KnownReferencePart("local"), KnownReferencePart("db.client")>>, receiver |-> FALSE, final |-> KnownReferencePart("db.client")],
  [parts |-> <<KnownReferencePart("catalogue"), KnownReferencePart("fxRates")>>, receiver |-> FALSE, final |-> KnownReferencePart("fxRates")]
}
ReferenceInputs == ReferenceCases \X {"static", "unsupported"}
HasReferenceGap(parts) == \E index \in DOMAIN parts : parts[index].kind = "gap"
ReferenceReceiver(parts) == \E index \in DOMAIN parts : parts[index].kind = "known" /\ parts[index].name \in {"db", "Db", "database"}
LastReferencePart(parts) == IF 3 \in DOMAIN parts THEN parts[3] ELSE IF 2 \in DOMAIN parts THEN parts[2] ELSE IF 1 \in DOMAIN parts THEN parts[1] ELSE ReferenceGap
ReferenceClassifyOutcome(partialPartsRetained) ==
  LET observed == [input \in ReferenceInputs |-> IF partialPartsRetained \/ ~HasReferenceGap(input[1].parts) THEN input[1].parts ELSE <<>>]
  IN [checked |-> TRUE,
          receiverRetained |-> \A input \in ReferenceInputs : input[1].receiver => ReferenceReceiver(observed[input]),
          finalPreserved |-> \A input \in ReferenceInputs : LastReferencePart(observed[input]) = input[1].final,
          unrelatedExcluded |-> \A input \in ReferenceInputs : ~input[1].receiver => ~ReferenceReceiver(observed[input])]
ReferenceClassifyValues == [choice \in BOOLEAN |-> ReferenceClassifyOutcome(choice)]

ReferenceClassify ==
  /\ PrivacyReady /\ privacy.query.checked /\ ~privacy.reference.checked
  /\ LET partialPartsRetained == TRUE
     IN privacy' = [privacy EXCEPT !.reference = ReferenceClassifyValues[partialPartsRetained]]
  /\ UNCHANGED <<baseVars, context>>

PrivacyOwnerFacts(wrappedOwnerFactsRetained, literalOwnerFactsRetained) ==
  { LET governedOwner == owner \in PrivacyOwners /\ (wrappedOwnerFactsRetained \/ owner \notin WrappedPrivacyOwners)
             /\ (literalOwnerFactsRetained \/ owner \notin LiteralPrivacyOwners)
         IN [expected |-> owner # "other", discovered |-> governedOwner]
         : owner \in (PrivacyOwners \cup {"other"}) }
PrivacyOwnerFactValues == [retain \in (BOOLEAN \X BOOLEAN) |-> PrivacyOwnerFacts(retain[1], retain[2])]

PrivacyChoose ==
  /\ PrivacyReady /\ privacy.key = "unselected" /\ privacy.binaryChecked /\ privacy.environment.checked /\ privacy.retention.checked /\ privacy.wrapper.checked /\ privacy.query.checked /\ privacy.reference.checked
  /\ LET wrappedOwnerFactsRetained == TRUE
         literalOwnerFactsRetained == TRUE
         ownerFacts == PrivacyOwnerFactValues[<<wrappedOwnerFactsRetained, literalOwnerFactsRetained>>]
     IN \E fact \in ownerFacts, key \in PrivacyKeys, value \in {"raw", "helper"}:
       /\ (fact.expected \/ key = "benign")
       /\ privacy' = [key |-> key, value |-> value, checked |-> FALSE,
                       ownerExpected |-> fact.expected, ownerDiscovered |-> fact.discovered,
                       discovered |-> FALSE, rejected |-> FALSE, binaryChecked |-> privacy.binaryChecked, binaryWrites |-> privacy.binaryWrites, environment |-> privacy.environment, retention |-> privacy.retention, wrapper |-> privacy.wrapper, query |-> privacy.query, reference |-> privacy.reference]
  /\ UNCHANGED <<baseVars, context>>
PrivacyEvaluate ==
  /\ PrivacyReady /\ privacy.key # "unselected" /\ ~privacy.checked
  /\ LET knownGateway == privacy.ownerDiscovered /\ privacy.key \in {"identifier", "quoted", "computed", "constant"}
     IN privacy' = [privacy EXCEPT !.checked = TRUE, !.discovered = knownGateway,
          !.rejected = privacy.ownerDiscovered /\ ((privacy.key = "unresolved") \/ (knownGateway /\ privacy.value = "raw"))]
  /\ UNCHANGED <<baseVars, context>>
PrivacyType ==
  /\ privacy.reference.checked \in BOOLEAN
  /\ privacy.reference.receiverRetained \in BOOLEAN
  /\ privacy.reference.finalPreserved \in BOOLEAN
  /\ privacy.reference.unrelatedExcluded \in BOOLEAN
  /\ privacy.query.checked \in BOOLEAN
  /\ privacy.query.discoveryExact \in BOOLEAN
  /\ privacy.query.unsupportedRefused \in BOOLEAN
  /\ privacy.query.unrelatedAllowed \in BOOLEAN
  /\ privacy.wrapper.checked \in BOOLEAN
  /\ privacy.wrapper.namesExact \in BOOLEAN
  /\ privacy.wrapper.databaseRefused \in BOOLEAN
  /\ privacy.wrapper.ordinaryAllowed \in BOOLEAN
  /\ privacy.retention.checked \in BOOLEAN
  /\ privacy.retention.exact \in BOOLEAN
  /\ privacy.retention.matchingAllowed \in BOOLEAN
  /\ privacy.retention.unsupportedRefused \in BOOLEAN
  /\ privacy.environment.apiOrdinaryAllowed \in BOOLEAN
  /\ privacy.environment.apiForbiddenRefused \in BOOLEAN
  /\ privacy.environment.authenticOrigins \in BOOLEAN
  /\ privacy.environment.checked \in BOOLEAN
  /\ privacy.environment.exactNames \in BOOLEAN
  /\ privacy.environment.exactPolicy \in BOOLEAN
  /\ privacy.binaryChecked \in BOOLEAN
  /\ privacy.binaryWrites \subseteq BinaryOperators
  /\ (~privacy.binaryChecked => privacy.binaryWrites = {})
  /\ privacy.ownerExpected \in BOOLEAN
  /\ (~privacy.ownerExpected /\ privacy.key # "unselected" => privacy.key = "benign")
  /\ privacy.ownerDiscovered \in BOOLEAN
  /\ privacy.key \in (PrivacyKeys \cup {"unselected"})
  /\ privacy.value \in {"none", "raw", "helper"}
  /\ privacy.checked \in BOOLEAN
  /\ privacy.discovered \in BOOLEAN
  /\ privacy.rejected \in BOOLEAN
KnownReceiverPartsRetained == privacy.reference.checked => privacy.reference.receiverRetained
FinalReferencePartPreserved == privacy.reference.checked => privacy.reference.finalPreserved
UnrelatedReceiverPartsExcluded == privacy.reference.checked => privacy.reference.unrelatedExcluded
UnsupportedQueriesRefused == privacy.query.checked => privacy.query.unsupportedRefused
QueryDiscoveryExact == privacy.query.checked => privacy.query.discoveryExact
UnrelatedQueriesAllowed == privacy.query.checked => privacy.query.unrelatedAllowed
WrapperDatabaseRefused == privacy.wrapper.checked => privacy.wrapper.databaseRefused
WrapperOrdinaryAllowed == privacy.wrapper.checked => privacy.wrapper.ordinaryAllowed
WrapperNamesDiscovered == privacy.wrapper.checked => privacy.wrapper.namesExact
RetentionProjectionExact == privacy.retention.checked => privacy.retention.exact
RetentionMatchesAllowed == privacy.retention.checked => privacy.retention.matchingAllowed
RetentionUnsupportedRefused == privacy.retention.checked => privacy.retention.unsupportedRefused
ModelApiOrdinaryKeysAllowed == privacy.environment.checked => privacy.environment.apiOrdinaryAllowed
ModelApiForbiddenSuffixRefused == privacy.environment.checked => privacy.environment.apiForbiddenRefused
EnvironmentOriginsAuthentic == privacy.environment.checked => privacy.environment.authenticOrigins
EnvironmentNamesPreserved == privacy.environment.checked => privacy.environment.exactNames
EnvironmentPolicyExact == privacy.environment.checked => privacy.environment.exactPolicy
GatewayBinaryReadsAllowed == privacy.binaryChecked => privacy.binaryWrites \cap {"comparison", "coalescing"} = {}
GatewayBinaryWritesKept == privacy.binaryChecked => AssignmentOperators \subseteq privacy.binaryWrites
GatewayOwnerDiscovered == privacy.checked /\ privacy.ownerExpected => privacy.ownerDiscovered
GatewayKeyDiscovered == privacy.checked /\ privacy.key \in {"identifier", "quoted", "computed", "constant"} => privacy.discovered
GatewayPrivacyRefused == privacy.checked /\ ((privacy.key \in {"identifier", "quoted", "computed", "constant"} /\ privacy.value = "raw") \/ privacy.key = "unresolved") => privacy.rejected
GatewayPrivacyAllowed == privacy.checked /\ (privacy.key = "benign" \/ (privacy.key \in {"identifier", "quoted", "computed", "constant"} /\ privacy.value = "helper")) => ~privacy.rejected

Init == /\ reserved = {"test"}
        /\ allocated = FALSE
        /\ automaticPort = "unallocated"
        /\ rootRuntime \in Runtimes
        /\ frontier = {<<rootRuntime, "entry">>}
        /\ visited = {}
        /\ selected = {}
        /\ closureChecked = FALSE
        /\ mode \in {"strict", "pending", "advisory"}
        /\ violations \in BOOLEAN
        /\ studioSetting = "empty"
        /\ checked = FALSE
        /\ exitCode = 0
        /\ reported = "unexamined"
        /\ sqlKind \in {"join", "ddl"}
        /\ schemaChecked = FALSE
        /\ discovered = "unexamined"
        /\ context \in ContextInit
        /\ privacy = [key |-> "unselected", value |-> "none", checked |-> FALSE, ownerExpected |-> FALSE, ownerDiscovered |-> FALSE, discovered |-> FALSE, rejected |-> FALSE, binaryChecked |-> FALSE, binaryWrites |-> {}, environment |-> [checked |-> FALSE, apiOrdinaryAllowed |-> FALSE, apiForbiddenRefused |-> FALSE, authenticOrigins |-> FALSE, exactNames |-> FALSE, exactPolicy |-> FALSE], retention |-> [checked |-> FALSE, exact |-> FALSE, matchingAllowed |-> FALSE, unsupportedRefused |-> FALSE], wrapper |-> [checked |-> FALSE, namesExact |-> FALSE, databaseRefused |-> FALSE, ordinaryAllowed |-> FALSE], query |-> [checked |-> FALSE, discoveryExact |-> FALSE, unsupportedRefused |-> FALSE, unrelatedAllowed |-> FALSE], reference |-> [checked |-> FALSE, receiverRetained |-> FALSE, finalPreserved |-> FALSE, unrelatedExcluded |-> FALSE]]
Evaluate == /\ ~checked
            /\ exitCode' = IF mode = "strict" /\ violations THEN 1 ELSE 0
            /\ reported' = IF mode = "strict" THEN IF violations THEN "fail" ELSE "pass" ELSE mode
            /\ checked' = TRUE
            /\ UNCHANGED <<privacy, context, reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, sqlKind, schemaChecked, discovered>>
Discover == /\ ~schemaChecked
            /\ discovered' = IF sqlKind = "join" THEN "none" ELSE "catalogue"
            /\ schemaChecked' = TRUE
            /\ UNCHANGED <<privacy, context, reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind>>
Walk == /\ ~closureChecked
        /\ frontier # {}
        /\ \E edge \in frontier:
             /\ frontier' = (frontier \ {edge}) \cup
                              ({<<edge[1], target>> : target \in RuntimeEdges(edge[2])} \ (visited \cup {edge}))
             /\ visited' = visited \cup {edge}
             /\ selected' = selected \cup {edge[2]}
        /\ UNCHANGED <<privacy, context, reserved, allocated, automaticPort, rootRuntime, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Finish == /\ ~closureChecked /\ frontier = {}
          /\ closureChecked' = TRUE
          /\ UNCHANGED <<privacy, context, reserved, allocated, automaticPort, rootRuntime, frontier, visited, selected, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Allocate == /\ ~allocated
            /\ automaticPort' \in ({"test", "free"} \ reserved)
            /\ allocated' = TRUE
            /\ UNCHANGED <<privacy, context, reserved, rootRuntime, frontier, visited, selected, closureChecked, mode, violations, studioSetting, checked, exitCode, reported, sqlKind, schemaChecked, discovered>>
Next == BinaryClassify \/ EnvironmentClassify \/ RetentionClassify \/ WrapperClassify \/ QueryClassify \/ ReferenceClassify \/ PrivacyChoose \/ PrivacyEvaluate \/ ContextOpaque \/ ContextSetting \/ ContextBegin \/ ContextBoundary \/ ContextLocal \/ ContextFinal \/ Allocate \/ Discover \/ Evaluate \/ Walk \/ Finish \/ (checked /\ closureChecked /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == /\ PrivacyType
          /\ ContextType
          /\ reserved = {"test"}
          /\ allocated \in BOOLEAN
          /\ automaticPort \in {"unallocated", "test", "free"}
          /\ rootRuntime \in Runtimes
          /\ frontier \subseteq (Runtimes \X Nodes)
          /\ visited \subseteq (Runtimes \X Nodes)
          /\ selected \subseteq Nodes
          /\ closureChecked \in BOOLEAN
          /\ mode \in {"strict", "pending", "advisory"}
          /\ violations \in BOOLEAN
          /\ studioSetting = "empty"
          /\ checked \in BOOLEAN
          /\ exitCode \in {0, 1}
          /\ reported \in {"unexamined", "fail", "pass", "pending", "advisory"}
          /\ sqlKind \in {"join", "ddl"}
          /\ schemaChecked \in BOOLEAN
          /\ discovered \in {"unexamined", "none", "catalogue"}
StrictFailure == checked => ((exitCode = 1) = (mode = "strict" /\ violations))
FutureIsVisible == checked /\ mode # "strict" => reported = mode
JoinAliasExcluded == schemaChecked /\ sqlKind = "join" => discovered = "none"
DDLRetained == schemaChecked /\ sqlKind = "ddl" => discovered = "catalogue"
ClosureExact == closureChecked => selected = {"entry", "middle", "fixture"}
OriginRetained == \A edge \in (frontier \cup visited): edge[1] = rootRuntime
UnrelatedExcluded == "unused" \notin selected
FixturePortsOwned == allocated => automaticPort \notin reserved
NoProviderRead == studioSetting = "empty"
=============================================================================
