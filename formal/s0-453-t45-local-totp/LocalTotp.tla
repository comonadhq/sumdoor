---- MODULE LocalTotp ----
CONSTANT RequireAal2

VARIABLES enrolOn, verifyOn, governance, stage, factor, token, verdict
settings == <<enrolOn, verifyOn, governance>>
vars == <<settings, stage, factor, token, verdict>>

Init ==
  /\ enrolOn \in BOOLEAN
  /\ verifyOn \in BOOLEAN
  /\ governance \in BOOLEAN
  /\ stage = "signedOut"
  /\ factor = "none"
  /\ token = "none"
  /\ verdict = "pending"

SignIn ==
  /\ stage = "signedOut"
  /\ stage' = "signedIn"
  /\ token' = "aal1"
  /\ UNCHANGED <<settings, factor, verdict>>

Enrol ==
  /\ stage = "signedIn"
  /\ stage' = IF enrolOn THEN "challenge" ELSE "done"
  /\ factor' = IF enrolOn THEN "pending" ELSE "none"
  /\ UNCHANGED <<settings, token, verdict>>

Verify ==
  /\ stage = "challenge"
  /\ stage' = "done"
  /\ factor' = IF verifyOn THEN "verified" ELSE "pending"
  /\ token' = IF verifyOn THEN "aal2" ELSE "aal1"
  /\ UNCHANGED <<settings, verdict>>

CallDoor ==
  /\ stage \in {"signedIn", "challenge", "done"}
  /\ verdict = "pending"
  /\ token' \in {"aal1", token}
  /\ LET allowed == governance /\ (token' = "aal2" \/ ~RequireAal2)
     IN verdict' = IF allowed THEN "allow" ELSE "refuse"
  /\ UNCHANGED <<settings, stage, factor>>

Next ==
  \/ (verdict = "pending" /\ (SignIn \/ Enrol \/ Verify \/ CallDoor))
  \/ (verdict # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ enrolOn \in BOOLEAN /\ verifyOn \in BOOLEAN /\ governance \in BOOLEAN
  /\ stage \in {"signedOut", "signedIn", "challenge", "done"}
  /\ factor \in {"none", "pending", "verified"}
  /\ token \in {"none", "aal1", "aal2"}
  /\ verdict \in {"pending", "allow", "refuse"}

VerifiedOnly == token = "aal2" => enrolOn /\ verifyOn /\ factor = "verified"
EnabledReachesAal2 ==
  stage = "done" /\ verdict = "pending" /\ enrolOn /\ verifyOn => token = "aal2"
RequiresAal2 == verdict = "allow" => token = "aal2"
RequiresGovernance == verdict = "allow" => governance
AdmitsAdmin == governance /\ token = "aal2" => verdict # "refuse"
====
