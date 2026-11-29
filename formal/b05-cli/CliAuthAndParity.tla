---- MODULE CliAuthAndParity ----
EXTENDS Naturals

VARIABLES
  stateMatch,
  issMatch,
  callbackError,
  timedOut,
  tokenState,
  requestTokenState,
  portalOnly,
  hasRest,
  hasMcp,
  hasCli,
  verdict

vars == <<
  stateMatch,
  issMatch,
  callbackError,
  timedOut,
  tokenState,
  requestTokenState,
  portalOnly,
  hasRest,
  hasMcp,
  hasCli,
  verdict
>>

TokenStates == {"absent", "fresh", "expired"}
RequestTokenStates == {"none", "fresh", "expired"}
Verdicts == {"all_doors", "recorded", "rest_only", "no_cli", "forbidden_door", "gap"}

ComputeVerdict(p, r, m, c) ==
  IF p THEN
    IF r \/ m \/ c THEN "forbidden_door" ELSE "recorded"
  ELSE
    IF ~r THEN "gap"
    ELSE IF ~m THEN "rest_only"
    ELSE IF ~c THEN "no_cli"
    ELSE "all_doors"

TypeOK ==
  /\ stateMatch \in BOOLEAN
  /\ issMatch \in BOOLEAN
  /\ callbackError \in BOOLEAN
  /\ timedOut \in BOOLEAN
  /\ tokenState \in TokenStates
  /\ requestTokenState \in RequestTokenStates
  /\ portalOnly \in BOOLEAN
  /\ hasRest \in BOOLEAN
  /\ hasMcp \in BOOLEAN
  /\ hasCli \in BOOLEAN
  /\ verdict \in Verdicts

Init ==
  /\ stateMatch = FALSE
  /\ issMatch = FALSE
  /\ callbackError = FALSE
  /\ timedOut = FALSE
  /\ tokenState = "absent"
  /\ requestTokenState = "none"
  /\ portalOnly = FALSE
  /\ hasRest = TRUE
  /\ hasMcp = TRUE
  /\ hasCli = TRUE
  /\ verdict = "all_doors"

ConfigureCallback ==
  /\ tokenState = "absent"
  /\ \E sm, im, ce, to \in BOOLEAN :
      /\ stateMatch' = sm
      /\ issMatch' = im
      /\ callbackError' = ce
      /\ timedOut' = to
  /\ UNCHANGED <<
      tokenState, requestTokenState,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

AcceptCallback ==
  /\ tokenState = "absent"
  /\ stateMatch /\ issMatch /\ ~callbackError /\ ~timedOut
  /\ tokenState' = "fresh"
  /\ UNCHANGED <<
      stateMatch, issMatch, callbackError, timedOut, requestTokenState,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

ExpireToken ==
  /\ tokenState = "fresh"
  /\ tokenState' = "expired"
  /\ UNCHANGED <<
      stateMatch, issMatch, callbackError, timedOut, requestTokenState,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

RefreshToken ==
  /\ tokenState = "expired"
  /\ \E ok \in BOOLEAN :
      tokenState' = IF ok THEN "fresh" ELSE "expired"
  /\ UNCHANGED <<
      stateMatch, issMatch, callbackError, timedOut, requestTokenState,
      portalOnly, hasRest, hasMcp, hasCli, verdict
    >>

CallApi ==
  /\ tokenState = "fresh"
  /\ requestTokenState' = tokenState
  /\ UNCHANGED <<
      stateMatch, issMatch, callbackError, timedOut, tokenState,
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
      stateMatch, issMatch, callbackError, timedOut, tokenState, requestTokenState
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
  (tokenState # "absent") => (stateMatch /\ issMatch /\ ~callbackError /\ ~timedOut)

NoExpiredTokenSent ==
  requestTokenState # "expired"

ParityVerdictSound ==
  /\ (~portalOnly /\ hasRest /\ hasMcp /\ hasCli) => (verdict = "all_doors")
  /\ (portalOnly /\ ~hasRest /\ ~hasMcp /\ ~hasCli) => (verdict = "recorded")
  /\ (portalOnly /\ (hasRest \/ hasMcp \/ hasCli)) => (verdict = "forbidden_door")
  /\ (~portalOnly /\ hasRest /\ hasMcp /\ ~hasCli) => (verdict = "no_cli")
  /\ (~portalOnly /\ hasRest /\ ~hasMcp) => (verdict = "rest_only")
  /\ (~portalOnly /\ ~hasRest) => (verdict = "gap")

====
