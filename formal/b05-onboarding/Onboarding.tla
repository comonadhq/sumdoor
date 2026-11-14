------------------------- MODULE Onboarding -------------------------
VARIABLES home, base, onboarded, ever, gated
vars == <<home, base, onboarded, ever, gated>>
Outcomes == {"none", "admitted", "refused"}
Stamp(h, b) == onboarded \/ (h /\ b)
Init == /\ home = FALSE
        /\ base = FALSE
        /\ onboarded = FALSE
        /\ ever = FALSE
        /\ gated = "none"
Update(setHome, setBase) ==
  /\ home' = (home \/ setHome)
  /\ base' = (base \/ setBase)
  /\ onboarded' = Stamp(home \/ setHome, base \/ setBase)
  /\ ever' = (ever \/ onboarded')
  /\ gated' = "none"
Gated == /\ gated' = IF onboarded THEN "admitted" ELSE "refused"
         /\ UNCHANGED <<home, base, onboarded, ever>>
Next == \/ \E h, b \in BOOLEAN : Update(h, b)
        \/ Gated
Spec == Init /\ [][Next]_vars
TypeOK == /\ home \in BOOLEAN
          /\ base \in BOOLEAN
          /\ onboarded \in BOOLEAN
          /\ ever \in BOOLEAN
          /\ gated \in Outcomes
StampedExactly == onboarded <=> (home /\ base)
GateExact == /\ gated = "admitted" => onboarded
             /\ gated = "refused" => ~onboarded
NeverCleared == ever => onboarded
=============================================================================
