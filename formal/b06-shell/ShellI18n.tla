---- MODULE ShellI18n ----
EXTENDS Naturals

VercelEnvs == {"unset", "development", "preview", "production"}
NodeEnvs == {"development", "production"}
MissingOutcomes == {"none", "throw", "empty_reported", "raw_key"}
ProxyOutcomes == {"pass", "login", "mfa"}

VARIABLES
  vercelEnv,
  nodeEnv,
  strictMessages,
  isServerRender,
  missingEncountered,
  missingOutcome,
  authenticated,
  needsMfa,
  isPublicPath,
  proxyOutcome

vars == <<vercelEnv, nodeEnv, strictMessages, isServerRender, missingEncountered, missingOutcome, authenticated, needsMfa, isPublicPath, proxyOutcome>>

TypeOK ==
  /\ vercelEnv \in VercelEnvs
  /\ nodeEnv \in NodeEnvs
  /\ strictMessages \in BOOLEAN
  /\ isServerRender \in BOOLEAN
  /\ missingEncountered \in BOOLEAN
  /\ missingOutcome \in MissingOutcomes
  /\ authenticated \in BOOLEAN
  /\ needsMfa \in BOOLEAN
  /\ isPublicPath \in BOOLEAN
  /\ proxyOutcome \in ProxyOutcomes

Init ==
  /\ vercelEnv = "unset"
  /\ nodeEnv = "production"
  /\ strictMessages = TRUE
  /\ isServerRender = FALSE
  /\ missingEncountered = FALSE
  /\ missingOutcome = "none"
  /\ authenticated = FALSE
  /\ needsMfa = FALSE
  /\ isPublicPath = TRUE
  /\ proxyOutcome = "pass"

EvaluateStrictness ==
  /\ \E env \in VercelEnvs, nEnv \in NodeEnvs:
       /\ vercelEnv' = env
       /\ nodeEnv' = nEnv
       /\ strictMessages' = (env /= "production")
  /\ missingEncountered' = FALSE
  /\ missingOutcome' = "none"
  /\ UNCHANGED <<isServerRender, authenticated, needsMfa, isPublicPath, proxyOutcome>>

HandleMissingMessage ==
  /\ \E serverRender \in BOOLEAN:
       /\ isServerRender' = serverRender
       /\ missingEncountered' = TRUE
       /\ missingOutcome' = IF (strictMessages \/ serverRender) THEN "throw" ELSE "empty_reported"
  /\ UNCHANGED <<vercelEnv, nodeEnv, strictMessages, authenticated, needsMfa, isPublicPath, proxyOutcome>>

RouteRequest ==
  /\ \E auth \in BOOLEAN, mfa \in BOOLEAN, pub \in BOOLEAN:
       /\ authenticated' = auth
       /\ needsMfa' = mfa
       /\ isPublicPath' = pub
       /\ proxyOutcome' =
            IF pub THEN "pass"
            ELSE IF ~auth THEN "login"
            ELSE IF mfa THEN "mfa"
            ELSE "pass"
  /\ UNCHANGED <<vercelEnv, nodeEnv, strictMessages, isServerRender, missingEncountered, missingOutcome>>

Next == EvaluateStrictness \/ HandleMissingMessage \/ RouteRequest

Spec == Init /\ [][Next]_vars

StrictOutsideProduction ==
  (vercelEnv /= "production") => strictMessages

MissingMessageNeverShowsKey ==
  /\ missingOutcome /= "raw_key"
  /\ ((strictMessages \/ isServerRender) /\ missingEncountered) => (missingOutcome = "throw")

MfaRequiredRedirectsToVerify ==
  (authenticated /\ needsMfa /\ ~isPublicPath) => (proxyOutcome = "mfa")

====
