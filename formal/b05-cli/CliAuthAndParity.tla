---- MODULE CliAuthAndParity ----
EXTENDS Naturals

VARIABLES
  stateMatch,
  callbackError,
  timedOut,
  tokenStored,
  tokenExpired,
  refreshSucceeded,
  apiCalledWithExpired,
  portalOnly,
  hasRest,
  hasMcp,
  hasCli,
  verdict

vars == <<
  stateMatch,
  callbackError,
  timedOut,
  tokenStored,
  tokenExpired,
  refreshSucceeded,
  apiCalledWithExpired,
  portalOnly,
  hasRest,
  hasMcp,
  hasCli,
  verdict
>>

Verdicts == {"all_doors", "recorded", "rest_only", "no_cli", "forbidden_door", "gap"}

ComputeVerdict(p, r, m, c) ==
  IF p THEN
    IF r \/ m \/ c THEN "forbidden_door" ELSE "recorded"
  ELSE
    IF ~r /\ ~m THEN "gap"
    ELSE IF r /\ ~m THEN "rest_only"
    ELSE IF ~r /\ m THEN "gap"
    ELSE IF ~c THEN "no_cli"
    ELSE "all_doors"

TypeOK ==
  /\ stateMatch \in BOOLEAN
  /\ callbackError \in BOOLEAN
  /\ timedOut \in BOOLEAN
  /\ tokenStored \in BOOLEAN
  /\ tokenExpired \in BOOLEAN
  /\ refreshSucceeded \in BOOLEAN
  /\ apiCalledWithExpired \in BOOLEAN
  /\ portalOnly \in BOOLEAN
  /\ hasRest \in BOOLEAN
  /\ hasMcp \in BOOLEAN
  /\ hasCli \in BOOLEAN
  /\ verdict \in Verdicts

Init ==
  /\ stateMatch = FALSE
  /\ callbackError = FALSE
  /\ timedOut = FALSE
  /\ tokenStored = FALSE
  /\ tokenExpired = FALSE
  /\ refreshSucceeded = FALSE
  /\ apiCalledWithExpired = FALSE
  /\ portalOnly = FALSE
  /\ hasRest = TRUE
  /\ hasMcp = TRUE
  /\ hasCli = TRUE
  /\ verdict = "all_doors"

ConfigureCallback ==
  /\ ~tokenStored
  /\ \E sm, ce, to \in BOOLEAN :
      /\ stateMatch' = sm
      /\ callbackError' = ce
      /\ timedOut' = to
  /\ UNCHANGED <<
      tokenStored, tokenExpired, refreshSucceeded, apiCalledWithExpired,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

AcceptCallback ==
  /\ ~tokenStored
  /\ stateMatch /\ ~callbackError /\ ~timedOut
  /\ tokenStored' = TRUE
  /\ tokenExpired' = FALSE
  /\ UNCHANGED <<
      stateMatch, callbackError, timedOut, refreshSucceeded, apiCalledWithExpired,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

ExpireToken ==
  /\ tokenStored
  /\ ~tokenExpired
  /\ tokenExpired' = TRUE
  /\ refreshSucceeded' = FALSE
  /\ UNCHANGED <<
      stateMatch, callbackError, timedOut, tokenStored, apiCalledWithExpired,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

RefreshToken ==
  /\ tokenStored
  /\ tokenExpired
  /\ \E ok \in BOOLEAN :
      /\ refreshSucceeded' = ok
      /\ tokenExpired' = IF ok THEN FALSE ELSE TRUE
  /\ UNCHANGED <<
      stateMatch, callbackError, timedOut, tokenStored, apiCalledWithExpired,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

CallApi ==
  /\ tokenStored
  /\ ~tokenExpired
  /\ apiCalledWithExpired' = tokenExpired
  /\ UNCHANGED <<
      stateMatch, callbackError, timedOut, tokenStored, tokenExpired, refreshSucceeded,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

EvaluateParity ==
  /\ \E p, r, m, c \in BOOLEAN :
      /\ portalOnly' = p
      /\ hasRest' = r
      /\ hasMcp' = m
      /\ hasCli' = c
      /\ verdict' = ComputeVerdict(p, r, m, c)
  /\ UNCHANGED <<
      stateMatch, callbackError, timedOut, tokenStored, tokenExpired,
      refreshSucceeded, apiCalledWithExpired
    >>

Next ==
  \/ ConfigureCallback
  \/ AcceptCallback
  \/ ExpireToken
  \/ RefreshToken
  \/ CallApi
  \/ EvaluateParity

Spec == Init /\ [][Next]_vars

NoTokenStoredOnInvalidCallback ==
  tokenStored => (stateMatch /\ ~callbackError /\ ~timedOut)

NoExpiredTokenSent ==
  ~apiCalledWithExpired

ParityVerdictSound ==
  /\ (~portalOnly /\ hasRest /\ hasMcp /\ hasCli) => (verdict = "all_doors")
  /\ (portalOnly /\ (hasRest \/ hasMcp \/ hasCli)) => (verdict = "forbidden_door")
  /\ (~portalOnly /\ hasRest /\ hasMcp /\ ~hasCli) => (verdict = "no_cli")
  /\ (~portalOnly /\ hasRest /\ ~hasMcp) => (verdict = "rest_only")

====
