------------------------------ MODULE TestCuts ------------------------------
Listed == {"shape", "constant", "fixture", "readback", "split", "control"}
Named == {"drift", "refusal"}
Catches(t) == CASE t \in {"shape", "drift"} -> {"shape"}
                [] t \in {"readback", "refusal"} -> {"write"}
                [] t = "split" -> {"split"}
                [] t = "control" -> {"zero"}
                [] OTHER -> {}
Tests == Listed \cup Named
Classes == UNION {Catches(t) : t \in Tests}
VARIABLES suite
vars == <<suite>>
Init == suite = Tests
Cut(t) == /\ t \in suite \cap Listed
          /\ Catches(t) \subseteq UNION {Catches(k) : k \in suite \ {t}}
          /\ suite' = suite \ {t}
Next == \/ \E t \in Listed : Cut(t)
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == suite \subseteq Tests
Caught == \A d \in Classes : \E k \in suite : d \in Catches(k)
NamedStay == Named \subseteq suite
=============================================================================
