---- MODULE OnboardingFlow ----
EXTENDS Naturals

\* Bounded finite-state safety model for B06/S5 onboarding gate,
\* safe next URL sanitization, and private Space Broadcast isolation
\* (DZ-77, D46, ADR 0009, ADR 0005 D1).

Users == {"owner", "other"}
NextKinds == {"root", "same_origin", "cross_origin", "protocol_relative"}
ChannelTargets == {"own_space", "other_space"}

VARIABLES
  onboarded,
  homeCountrySet,
  baseCurrencySet,
  nextKind,
  sanitizedNext,
  routeOutcome,
  channelTarget,
  broadcastDeliveredToOther

vars == <<onboarded, homeCountrySet, baseCurrencySet, nextKind, sanitizedNext, routeOutcome, channelTarget, broadcastDeliveredToOther>>

TypeOK ==
  /\ onboarded \in BOOLEAN
  /\ homeCountrySet \in BOOLEAN
  /\ baseCurrencySet \in BOOLEAN
  /\ nextKind \in NextKinds
  /\ sanitizedNext \in {"none", "root", "same_origin"}
  /\ routeOutcome \in {"allow", "redirect_onboarding"}
  /\ channelTarget \in ChannelTargets
  /\ broadcastDeliveredToOther \in BOOLEAN

Init ==
  /\ onboarded = FALSE
  /\ homeCountrySet = FALSE
  /\ baseCurrencySet = FALSE
  /\ nextKind = "root"
  /\ sanitizedNext = "none"
  /\ routeOutcome = "redirect_onboarding"
  /\ channelTarget = "own_space"
  /\ broadcastDeliveredToOther = FALSE

VisitProtectedRoute ==
  /\ \E nk \in NextKinds:
       /\ nextKind' = nk
       /\ sanitizedNext' =
            IF nk = "same_origin" THEN "same_origin"
            ELSE IF nk = "root" THEN "root"
            ELSE "none"
       /\ routeOutcome' = IF onboarded THEN "allow" ELSE "redirect_onboarding"
  /\ UNCHANGED <<onboarded, homeCountrySet, baseCurrencySet, channelTarget, broadcastDeliveredToOther>>

SaveHomeCountry ==
  /\ ~onboarded
  /\ homeCountrySet' = TRUE
  /\ UNCHANGED <<onboarded, baseCurrencySet, nextKind, sanitizedNext, routeOutcome, channelTarget, broadcastDeliveredToOther>>

SaveBaseCurrency ==
  /\ homeCountrySet
  /\ baseCurrencySet' = TRUE
  /\ onboarded' = TRUE
  /\ routeOutcome' = "allow"
  /\ UNCHANGED <<homeCountrySet, nextKind, sanitizedNext, channelTarget, broadcastDeliveredToOther>>

BroadcastSpaceUpdate ==
  /\ \E target \in ChannelTargets:
       /\ channelTarget' = target
       /\ broadcastDeliveredToOther' = FALSE
  /\ UNCHANGED <<onboarded, homeCountrySet, baseCurrencySet, nextKind, sanitizedNext, routeOutcome>>

Next ==
  \/ VisitProtectedRoute
  \/ SaveHomeCountry
  \/ SaveBaseCurrency
  \/ BroadcastSpaceUpdate

Spec == Init /\ [][Next]_vars

UnonboardedAlwaysRedirected ==
  (~onboarded) => (routeOutcome = "redirect_onboarding")

UnsafeNextDropped ==
  (nextKind \in {"cross_origin", "protocol_relative"}) => (sanitizedNext = "none")

OnboardedRequiresCountryAndCurrency ==
  onboarded => (homeCountrySet /\ baseCurrencySet)

PrivateBroadcastIsolated ==
  ~broadcastDeliveredToOther

====
