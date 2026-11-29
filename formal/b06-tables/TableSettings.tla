---- MODULE TableSettings ----
EXTENDS Naturals

\* Bounded finite-state safety model for B06/S4b table column settings,
\* sticky prefix preservation, amount column 168px minimum floor, and
\* drag-vs-click separation (DZ-90, ADR 0007 D3).

MinAmountWidth == 168
MaxColumnWidth == 720
CandidateWidths == {80, 120, 168, 220, 400, 900}
DragDistances == {0, 4, 8, 16}

VARIABLES
  amountWidth,
  stickyVisible,
  stickyPrefixHeld,
  dragDistance,
  dragActive,
  rowClickFired

vars == <<amountWidth, stickyVisible, stickyPrefixHeld, dragDistance, dragActive, rowClickFired>>

TypeOK ==
  /\ amountWidth \in 0..900
  /\ stickyVisible \in BOOLEAN
  /\ stickyPrefixHeld \in BOOLEAN
  /\ dragDistance \in DragDistances
  /\ dragActive \in BOOLEAN
  /\ rowClickFired \in BOOLEAN

Init ==
  /\ amountWidth = MinAmountWidth
  /\ stickyVisible = TRUE
  /\ stickyPrefixHeld = TRUE
  /\ dragDistance = 0
  /\ dragActive = FALSE
  /\ rowClickFired = FALSE

ClampWidth(w) ==
  IF w < MinAmountWidth THEN MinAmountWidth
  ELSE IF w > MaxColumnWidth THEN MaxColumnWidth
  ELSE w

ResizeAmount ==
  /\ \E w \in CandidateWidths:
       amountWidth' = ClampWidth(w)
  /\ UNCHANGED <<stickyVisible, stickyPrefixHeld, dragDistance, dragActive, rowClickFired>>

SanitizeVisibilityAndOrder ==
  /\ stickyVisible' = TRUE
  /\ stickyPrefixHeld' = TRUE
  /\ UNCHANGED <<amountWidth, dragDistance, dragActive, rowClickFired>>

PointerMove ==
  /\ \E d \in DragDistances:
       /\ dragDistance' = d
       /\ dragActive' = (d >= 8)
       /\ rowClickFired' = FALSE
  /\ UNCHANGED <<amountWidth, stickyVisible, stickyPrefixHeld>>

ClickCell ==
  /\ rowClickFired' = ~dragActive
  /\ UNCHANGED <<amountWidth, stickyVisible, stickyPrefixHeld, dragDistance, dragActive>>

Next ==
  \/ ResizeAmount
  \/ SanitizeVisibilityAndOrder
  \/ PointerMove
  \/ ClickCell

Spec == Init /\ [][Next]_vars

AmountFloorPreserved ==
  amountWidth >= MinAmountWidth /\ amountWidth <= MaxColumnWidth

StickyPrefixLocked ==
  stickyVisible /\ stickyPrefixHeld

DragNeverTriggersRowClick ==
  dragActive => ~rowClickFired

====
