------------------------- MODULE OAuthLifecycle -------------------------
VARIABLES onboarded, code, tokens, cached, compromised, scopes
vars == <<onboarded, code, tokens, cached, compromised, scopes>>

TokenSlots == {1, 2}
CodeStates == {"none", "issued", "used"}
TokenStates == {"none", "active", "revoked"}
ScopeStates == {"none", "concrete"}

Init ==
  /\ onboarded = FALSE
  /\ code = "none"
  /\ tokens = [t \in TokenSlots |-> "none"]
  /\ cached = {}
  /\ compromised = FALSE
  /\ scopes = "none"

Onboard ==
  /\ onboarded = FALSE
  /\ onboarded' = TRUE
  /\ UNCHANGED <<code, tokens, cached, compromised, scopes>>

Allow ==
  /\ onboarded = TRUE
  /\ code = "none"
  /\ code' = "issued"
  /\ scopes' = "concrete"
  /\ UNCHANGED <<onboarded, tokens, cached, compromised>>

ExchangeCode ==
  /\ code = "issued"
  /\ tokens[1] = "none"
  /\ code' = "used"
  /\ tokens' = [tokens EXCEPT ![1] = "active"]
  /\ UNCHANGED <<onboarded, cached, compromised, scopes>>

ReplayCode ==
  /\ code = "used"
  /\ tokens' = [t \in TokenSlots |-> IF tokens[t] = "active" THEN "revoked" ELSE tokens[t]]
  /\ cached' = {}
  /\ compromised' = TRUE
  /\ UNCHANGED <<onboarded, code, scopes>>

CacheToken(t) ==
  /\ tokens[t] = "active"
  /\ cached' = cached \cup {t}
  /\ UNCHANGED <<onboarded, code, tokens, compromised, scopes>>

RotateRefresh ==
  /\ tokens[1] = "active"
  /\ tokens[2] = "none"
  /\ tokens' = [tokens EXCEPT ![1] = "revoked", ![2] = "active"]
  /\ cached' = cached \ {1}
  /\ UNCHANGED <<onboarded, code, compromised, scopes>>

ReuseRefresh ==
  /\ tokens[1] = "revoked"
  /\ tokens' = [t \in TokenSlots |-> IF tokens[t] = "active" THEN "revoked" ELSE tokens[t]]
  /\ cached' = {}
  /\ compromised' = TRUE
  /\ UNCHANGED <<onboarded, code, scopes>>

RevokeToken(t) ==
  /\ tokens[t] = "active"
  /\ tokens' = [tokens EXCEPT ![t] = "revoked"]
  /\ cached' = cached \ {t}
  /\ UNCHANGED <<onboarded, code, compromised, scopes>>

Next ==
  \/ Onboard
  \/ Allow
  \/ ExchangeCode
  \/ ReplayCode
  \/ \E t \in TokenSlots : CacheToken(t)
  \/ RotateRefresh
  \/ ReuseRefresh
  \/ \E t \in TokenSlots : RevokeToken(t)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ onboarded \in BOOLEAN
  /\ code \in CodeStates
  /\ tokens \in [TokenSlots -> TokenStates]
  /\ cached \subseteq TokenSlots
  /\ compromised \in BOOLEAN
  /\ scopes \in ScopeStates

CodeRequiresOnboarding == code # "none" => onboarded

CodeConcreteScopes == code # "none" => scopes = "concrete"

ActiveTokenRequiresUsedCode ==
  (\E t \in TokenSlots : tokens[t] = "active") => code = "used"

SingleActiveToken == ~(tokens[1] = "active" /\ tokens[2] = "active")

CompromiseRevokesAll ==
  compromised => (\A t \in TokenSlots : tokens[t] # "active")

CacheNeverHoldsRevoked ==
  \A t \in cached : tokens[t] = "active"
=============================================================================
