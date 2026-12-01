---- MODULE VercelDocsGuard ----
EXTENDS Naturals

AuthStates == {"anonymous", "mfa_pending", "authenticated"}

VARIABLES authState, relayPassed, dashboardStorageWritten, websiteOptedOut, websiteStorageWritten, websiteEventSent

vars == <<authState, relayPassed, dashboardStorageWritten, websiteOptedOut, websiteStorageWritten, websiteEventSent>>

TypeOK ==
  /\ authState \in AuthStates
  /\ relayPassed \in BOOLEAN
  /\ dashboardStorageWritten \in BOOLEAN
  /\ websiteOptedOut \in BOOLEAN
  /\ websiteStorageWritten \in BOOLEAN
  /\ websiteEventSent \in BOOLEAN

Init ==
  /\ authState = "anonymous"
  /\ relayPassed = FALSE
  /\ dashboardStorageWritten = FALSE
  /\ websiteOptedOut = FALSE
  /\ websiteStorageWritten = FALSE
  /\ websiteEventSent = FALSE

RequestRelayUnauthenticated ==
  /\ authState' = "anonymous"
  /\ relayPassed' = FALSE
  /\ UNCHANGED <<dashboardStorageWritten, websiteOptedOut, websiteStorageWritten, websiteEventSent>>

RequestRelayMfaPending ==
  /\ authState' = "mfa_pending"
  /\ relayPassed' = FALSE
  /\ UNCHANGED <<dashboardStorageWritten, websiteOptedOut, websiteStorageWritten, websiteEventSent>>

RequestRelayAuthenticated ==
  /\ authState' = "authenticated"
  /\ relayPassed' = TRUE
  /\ UNCHANGED <<dashboardStorageWritten, websiteOptedOut, websiteStorageWritten, websiteEventSent>>

LoadDashboardFresh ==
  /\ dashboardStorageWritten' = FALSE
  /\ UNCHANGED <<authState, relayPassed, websiteOptedOut, websiteStorageWritten, websiteEventSent>>

LoadWebsiteFresh ==
  /\ ~websiteOptedOut
  /\ websiteStorageWritten' = FALSE
  /\ websiteEventSent' = TRUE
  /\ UNCHANGED <<authState, relayPassed, dashboardStorageWritten, websiteOptedOut>>

OptOutWebsite ==
  /\ websiteOptedOut' = TRUE
  /\ websiteStorageWritten' = TRUE
  /\ websiteEventSent' = FALSE
  /\ UNCHANGED <<authState, relayPassed, dashboardStorageWritten>>

ReloadWebsiteOptedOut ==
  /\ websiteOptedOut
  /\ websiteEventSent' = FALSE
  /\ UNCHANGED <<authState, relayPassed, dashboardStorageWritten, websiteOptedOut, websiteStorageWritten>>

OptBackInWebsite ==
  /\ websiteOptedOut
  /\ websiteOptedOut' = FALSE
  /\ websiteStorageWritten' = FALSE
  /\ websiteEventSent' = FALSE
  /\ UNCHANGED <<authState, relayPassed, dashboardStorageWritten>>

Next ==
  \/ RequestRelayUnauthenticated
  \/ RequestRelayMfaPending
  \/ RequestRelayAuthenticated
  \/ LoadDashboardFresh
  \/ LoadWebsiteFresh
  \/ OptOutWebsite
  \/ ReloadWebsiteOptedOut
  \/ OptBackInWebsite

Spec == Init /\ [][Next]_vars

AnonymousRelayNeverPasses ==
  authState = "anonymous" => ~relayPassed

MfaPendingRelayNeverPasses ==
  authState = "mfa_pending" => ~relayPassed

FreshDashboardWritesNoStorage ==
  ~dashboardStorageWritten

FreshWebsiteWritesNoStorage ==
  ~websiteOptedOut => ~websiteStorageWritten

OptedOutWebsiteNeverEmits ==
  websiteOptedOut => ~websiteEventSent

====
