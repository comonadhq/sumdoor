------------------------------ MODULE ProviderDeferral ------------------------------
EXTENDS Naturals, Sequences

CoreBlocks == {
  "B09", "B16b", "B18", "B20", "B21", "B23", "B24",
  "B25core", "B26core", "B27core", "B28", "B29", "B30", "B31"
}
ProviderBlocks == {"B13", "T40", "B16", "B17", "B25prov", "B26prov", "B27prov", "B32"}
AllBlocks == CoreBlocks \cup ProviderBlocks

Deps(b) ==
  CASE b = "B09" -> {}
    [] b = "B16b" -> {}
    [] b = "B18" -> {"B09"}
    [] b = "B21" -> {"B09"}
    [] b = "B20" -> {"B16b", "B18"}
    [] b = "B23" -> {"B20"}
    [] b = "B24" -> {"B18", "B20", "B21", "B23"}
    [] b = "B25core" -> {"B16b"}
    [] b = "B26core" -> {"B20"}
    [] b = "B27core" -> {"B23"}
    [] b = "B28" -> {"B18", "B20"}
    [] b = "B29" -> {"B16b", "B18", "B20", "B21", "B23", "B24"}
    [] b = "B30" -> {"B25core"}
    [] b = "B31" -> {"B21"}
    [] b = "B13" -> {"B26core", "B27core", "B28", "B29", "B30", "B31"}
    [] b = "T40" -> {"B09", "B13"}
    [] b = "B16" -> {"B13", "T40", "B16b"}
    [] b = "B17" -> {"B13", "B16", "B16b"}
    [] b = "B25prov" -> {"B16"}
    [] b = "B26prov" -> {"B13", "B17", "B26core"}
    [] b = "B27prov" -> {"B13", "B16", "B27core"}
    [] b = "B32" -> {"B13", "B16", "B17", "B18", "B21", "B25core", "B25prov", "B31"}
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
ProvidersAfterCore ==
  (\E p \in ProviderBlocks : p \in done) => CoreBlocks \subseteq done
=============================================================================
