---- MODULE StackEncryptionKey ----
EXTENDS Naturals

CONSTANT MaxKey

VARIABLES line, key, before, next, step

vars == <<line, key, before, next, step>>

Lines == {"absent", "blank", "key"}
Steps == {"init", "edit", "render", "bootstrap"}

TypeOK ==
  /\ line \in Lines
  /\ key \in 0..(MaxKey + 1)
  /\ before \in 0..(MaxKey + 1)
  /\ next \in 2..(MaxKey + 1)
  /\ step \in Steps

Init ==
  /\ line \in Lines
  /\ key = IF line = "key" THEN 1 ELSE 0
  /\ before = key
  /\ next = 2
  /\ step = "init"

EditByHand ==
  /\ line' \in {"absent", "blank"}
  /\ key' = 0
  /\ before' = key
  /\ step' = "edit"
  /\ UNCHANGED next

RenderLane ==
  /\ next <= MaxKey
  /\ line' = "key"
  /\ key' = next
  /\ before' = key
  /\ next' = next + 1
  /\ step' = "render"

BootstrapFill ==
  /\ line # "key"
  /\ next <= MaxKey
  /\ line' = "key"
  /\ key' = next
  /\ before' = key
  /\ next' = next + 1
  /\ step' = "bootstrap"

BootstrapKeep ==
  /\ line = "key"
  /\ line' = "key"
  /\ key' = key
  /\ before' = key
  /\ step' = "bootstrap"
  /\ UNCHANGED next

Next ==
  \/ EditByHand
  \/ RenderLane
  \/ BootstrapFill
  \/ BootstrapKeep

Spec == Init /\ [][Next]_vars

ToolAlwaysLeavesKey ==
  step \in {"render", "bootstrap"} => line = "key" /\ key > 0

RenderTakesFreshKey ==
  step = "render" => key # before

BootstrapKeepsHeldKey ==
  step = "bootstrap" /\ before > 0 => key = before
====
