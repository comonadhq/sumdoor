---------------------------- MODULE ReadEnvelope ----------------------------

ServerStates == {"ready", "partial", "not_available", "not_enabled", "empty"}
UiOnlyStates == {"loading", "updating", "error"}
AllStates == ServerStates \cup UiOnlyStates
Reasons == {
  "history_shallow",
  "no_balance",
  "needs_review",
  "missing_rate",
  "provider_unsupported",
  "plan_gated"
}
NotEnabledReasons == {"provider_unsupported", "plan_gated"}
ReasonOrNone == Reasons \cup {"none"}

VARIABLES state, hasData, reason, hasDetail, isUi, tupleIntact

vars == <<state, hasData, reason, hasDetail, isUi, tupleIntact>>

TypeOK ==
  /\ state \in AllStates
  /\ hasData \in BOOLEAN
  /\ reason \in ReasonOrNone
  /\ hasDetail \in BOOLEAN
  /\ isUi \in BOOLEAN
  /\ tupleIntact \in BOOLEAN

Init ==
  /\ state = "empty"
  /\ hasData = FALSE
  /\ reason = "none"
  /\ hasDetail = FALSE
  /\ isUi = FALSE
  /\ tupleIntact = TRUE

EmitServer(st, r, det) ==
  /\ st \in ServerStates
  /\ r \in ReasonOrNone
  /\ det \in BOOLEAN
  /\ (st \in {"ready", "empty"} => r = "none")
  /\ (st \in {"partial", "not_available"} => r \in Reasons)
  /\ (st = "not_enabled" => r \in NotEnabledReasons)
  /\ state' = st
  /\ hasData' = (st \in {"ready", "partial"})
  /\ reason' = r
  /\ hasDetail' = IF st \in {"partial", "not_available", "not_enabled"} THEN det ELSE FALSE
  /\ isUi' = FALSE
  /\ UNCHANGED <<tupleIntact>>

RenderUi(st, r, det) ==
  /\ st \in AllStates
  /\ r \in ReasonOrNone
  /\ det \in BOOLEAN
  /\ (st \in {"ready", "empty", "loading", "updating", "error"} => r = "none")
  /\ (st \in {"partial", "not_available"} => r \in Reasons)
  /\ (st = "not_enabled" => r \in NotEnabledReasons)
  /\ state' = st
  /\ hasData' = (st \in {"ready", "updating", "partial"})
  /\ reason' = r
  /\ hasDetail' = IF st \in {"partial", "not_available", "not_enabled"} THEN det ELSE FALSE
  /\ isUi' = TRUE
  /\ UNCHANGED <<tupleIntact>>

CheckTuple(removed) ==
  /\ removed = FALSE
  /\ tupleIntact' = TRUE
  /\ UNCHANGED <<state, hasData, reason, hasDetail, isUi>>

Next ==
  \/ \E st \in ServerStates, r \in ReasonOrNone, det \in BOOLEAN : EmitServer(st, r, det)
  \/ \E st \in AllStates, r \in ReasonOrNone, det \in BOOLEAN : RenderUi(st, r, det)
  \/ \E removed \in BOOLEAN : CheckTuple(removed)

Spec == Init /\ [][Next]_vars

AbsenceCarriesNoData ==
  state \in {"not_available", "not_enabled", "empty", "loading", "error"} => ~hasData

NotEnabledReasonBounded ==
  state = "not_enabled" => reason \in NotEnabledReasons

ReasonInCanonicalTuple ==
  state \in {"partial", "not_available", "not_enabled"} => reason \in Reasons

TuplePreserved ==
  tupleIntact = TRUE

=============================================================================
