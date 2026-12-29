---- MODULE Chart ----
EXTENDS Integers

VARIABLES forced, reduced, renderer, phase, hidden, visible, twin, stop, selected, motion, changed
facts == <<forced, reduced, renderer>>
vars == <<facts, phase, hidden, visible, twin, stop, selected, motion, changed>>
points == 1..3

Init ==
  /\ forced \in BOOLEAN /\ reduced \in BOOLEAN /\ renderer \in {"primary", "fallback"}
  /\ phase = "server" /\ hidden = forced /\ visible = FALSE /\ twin = ~forced
  /\ stop = 0 /\ selected = 0 /\ motion = "none" /\ changed = FALSE

Hydrate ==
  /\ phase = "server" /\ phase' = "ready"
  /\ visible' = ~hidden /\ stop' = 1
  /\ UNCHANGED <<facts, hidden, twin, selected, motion, changed>>

Toggle ==
  /\ phase # "server" /\ ~forced
  /\ hidden' = ~hidden /\ visible' = hidden
  /\ twin' = hidden
  /\ UNCHANGED <<facts, phase, stop, selected, motion, changed>>

Navigate ==
  /\ phase # "server"
  /\ \/ /\ stop' = (stop % 3) + 1 /\ UNCHANGED selected
     \/ /\ stop' = ((stop + 1) % 3) + 1 /\ UNCHANGED selected
     \/ /\ selected' \in {0, stop} /\ UNCHANGED stop
  /\ UNCHANGED <<facts, phase, hidden, visible, twin, motion, changed>>

Period ==
  /\ phase # "server" /\ phase' = "updated" /\ changed' \in BOOLEAN
  /\ motion' = IF reduced \/ renderer = "fallback" THEN "none"
               ELSE IF changed' THEN "fade" ELSE "morph"
  /\ UNCHANGED <<facts, hidden, visible, twin, selected, stop>>

Next == Hydrate \/ Toggle \/ Navigate \/ Period
Spec == Init /\ [][Next]_vars
TypeOK == /\ hidden \in BOOLEAN /\ selected \in 0..3 /\ stop \in 0..3
          /\ phase \in {"server", "ready", "updated"}
Privacy == /\ forced => hidden
           /\ hidden => (~visible /\ ~twin)
Parity == (phase # "server") => (visible = twin /\ visible = ~hidden)
Roving == IF phase = "server" THEN stop = 0 ELSE stop \in points
Motion == IF phase # "updated" \/ reduced \/ renderer = "fallback" THEN motion = "none"
          ELSE IF changed THEN motion = "fade" ELSE motion = "morph"
====
