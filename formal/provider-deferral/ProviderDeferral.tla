------------------------------ MODULE ProviderDeferral ------------------------------
EXTENDS Naturals, Sequences

CoreBlocks == {"B09", "B16b", "B18", "B20", "B21", "B23", "B24", "B25core", "B26", "B27", "B28", "B29", "B30", "B31"}
ProviderBlocks == {"B13", "B16", "B17", "B25prov", "B32"}
AllBlocks == CoreBlocks \cup ProviderBlocks

Deps(b) ==
  CASE b = "B20" -> {"B16b"}
    [] b = "B25core" -> {"B16b"}
    [] b = "B29" -> {"B16b"}
    [] b = "B30" -> {"B25core"}
    [] b = "B16" -> {"B13", "B16b"}
    [] b = "B17" -> {"B13", "B16", "B16b"}
    [] b = "B25prov" -> {"B16"}
    [] b = "B32" -> {"B13", "B16", "B17", "B25prov", "B31"}
    [] OTHER -> {}

VARIABLES done
vars == <<done>>

Init == done = {}

Complete(b) ==
  /\ b \in AllBlocks \ done
  /\ Deps(b) \subseteq done
  /\ done' = done \cup {b}

Next ==
  \/ \E b \in AllBlocks : Complete(b)
  \/ (AllBlocks \subseteq done /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

TypeOK == done \subseteq AllBlocks
EdgesHeld == \A b \in AllBlocks : b \in done => Deps(b) \subseteq done
CoreNeverWaitsOnProviders == \A b \in CoreBlocks : Deps(b) \cap ProviderBlocks = {}
ProvidersWaitOnNotifCore ==
  ("B16" \in done \/ "B17" \in done) => "B16b" \in done
=============================================================================
