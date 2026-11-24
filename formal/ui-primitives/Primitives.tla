---------------------------- MODULE Primitives ----------------------------
EXTENDS Integers, FiniteSets
VARIABLES state, amount, exponent, masked, rendered, visible, units, fraction, accessible, detailPhase, focus, submitted, retried, retryAtOpen
vars == <<state, amount, exponent, masked, rendered, visible, units, fraction, accessible, detailPhase, focus, submitted, retried, retryAtOpen>>
States == {"loading", "updating", "partial", "not_available", "empty", "error", "ready"}
HasValue == state \in {"ready", "updating", "partial"}
HasDetail == state \in {"not_available", "error"}
DetailVars == <<detailPhase, focus, submitted, retried, retryAtOpen>>
Magnitude == IF amount < 0 THEN -amount ELSE amount
Scale == 10^exponent
Init == /\ state \in States
        /\ amount \in -3..3
        /\ exponent \in {0,2,3}
        /\ masked \in BOOLEAN
        /\ rendered = FALSE
        /\ visible = FALSE
        /\ units = 0 /\ fraction = 0 /\ accessible = 99
        /\ detailPhase = "closed" /\ focus = "elsewhere"
        /\ submitted = FALSE /\ retried = FALSE /\ retryAtOpen = FALSE
Render == /\ ~rendered
          /\ rendered' = TRUE
          /\ visible' = (HasValue /\ ~masked)
          /\ units' = IF HasValue /\ ~masked THEN Magnitude \div Scale ELSE 0
          /\ fraction' = IF HasValue /\ ~masked THEN Magnitude % Scale ELSE 0
          /\ accessible' = IF HasValue /\ ~masked THEN amount ELSE 99
          /\ UNCHANGED <<state, amount, exponent, masked, DetailVars>>
FocusTrigger == /\ rendered /\ HasDetail /\ detailPhase \in {"closed", "returned"}
                /\ focus' = "trigger"
                /\ UNCHANGED <<state, amount, exponent, masked, rendered, visible, units, fraction, accessible, detailPhase, submitted, retried, retryAtOpen>>
OpenDetail == /\ rendered /\ HasDetail /\ focus = "trigger"
              /\ detailPhase \in {"closed", "returned"}
              /\ detailPhase' = "open" /\ focus' = "popup"
              /\ submitted' = FALSE /\ retried' = retried /\ retryAtOpen' = retried
              /\ UNCHANGED <<state, amount, exponent, masked, rendered, visible, units, fraction, accessible>>
DismissDetail == /\ detailPhase = "open"
                 /\ detailPhase' = "dismissed" /\ focus' = "elsewhere"
                 /\ UNCHANGED <<state, amount, exponent, masked, rendered, visible, units, fraction, accessible, submitted, retried, retryAtOpen>>
ReturnFocus == /\ detailPhase = "dismissed"
               /\ detailPhase' = "returned" /\ focus' = "trigger"
               /\ UNCHANGED <<state, amount, exponent, masked, rendered, visible, units, fraction, accessible, submitted, retried, retryAtOpen>>
Retry == /\ rendered /\ state = "error" /\ detailPhase = "closed" /\ ~retried
         /\ retried' = TRUE /\ submitted' = FALSE
         /\ UNCHANGED <<state, amount, exponent, masked, rendered, visible, units, fraction, accessible, detailPhase, focus, retryAtOpen>>
Next == Render \/ FocusTrigger \/ OpenDetail \/ DismissDetail \/ ReturnFocus \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ state \in States /\ amount \in -3..3 /\ exponent \in {0,2,3}
          /\ masked \in BOOLEAN /\ rendered \in BOOLEAN /\ visible \in BOOLEAN
          /\ units \in Nat /\ fraction \in Nat /\ accessible \in (-3..3) \cup {99}
          /\ detailPhase \in {"closed", "open", "dismissed", "returned"}
          /\ focus \in {"elsewhere", "trigger", "popup"}
          /\ submitted \in BOOLEAN /\ retried \in BOOLEAN /\ retryAtOpen \in BOOLEAN
MissingDistinct == rendered /\ ~HasValue => ~visible /\ accessible = 99
ExactMoney == rendered /\ visible => units * Scale + fraction = Magnitude
StableUpdating == rendered /\ state = "updating" /\ ~masked => visible /\ accessible = amount
MaskPrivate == rendered /\ masked => ~visible /\ accessible = 99
DetailAvailable == detailPhase # "closed" => HasDetail /\ rendered
PopupFocus == detailPhase = "open" => focus = "popup"
FocusReturned == detailPhase = "returned" => focus = "trigger"
NoFormSubmission == ~submitted
DetailIsolated == detailPhase \in {"open", "dismissed", "returned"} => retried = retryAtOpen
=============================================================================
