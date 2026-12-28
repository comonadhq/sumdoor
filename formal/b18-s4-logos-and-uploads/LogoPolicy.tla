---- MODULE LogoPolicy ----
EXTENDS Naturals

VARIABLES down, path, signedOK, admin, plaid, browser, valid, step,
          requested, source, shown, decoded, encoded
inputs == <<down, path, signedOK, admin, plaid, browser, valid>>
vars == <<inputs, step, requested, source, shown, decoded, encoded>>
Initials == "monogram"
Explicit == {"private", "admin", "provider"}

Init ==
  /\ down \in BOOLEAN
  /\ path \in {"own", "foreign", "missing"}
  /\ signedOK \in BOOLEAN
  /\ admin \in BOOLEAN /\ plaid \in BOOLEAN /\ browser \in BOOLEAN
  /\ valid \in SUBSET {"size", "format", "dimensions", "scans"}
  /\ step = 0 /\ requested = FALSE
  /\ source = Initials /\ shown = Initials
  /\ decoded = FALSE /\ encoded = FALSE

Sign ==
  /\ step = 0
  /\ requested' = (~down /\ path = "own")
  /\ step' = 1
  /\ UNCHANGED <<inputs, source, shown, decoded, encoded>>

Resolve ==
  /\ step = 1
  /\ source' = IF down THEN Initials
               ELSE IF requested /\ signedOK THEN "private"
               ELSE IF admin THEN "admin"
               ELSE IF plaid THEN "provider"
               ELSE IF browser THEN "descriptor"
               ELSE Initials
  /\ step' = 2
  /\ UNCHANGED <<inputs, requested, shown, decoded, encoded>>

Render ==
  /\ step = 2
  /\ shown' = IF source = "descriptor" THEN "brandfetch" ELSE source
  /\ step' = 3
  /\ UNCHANGED <<inputs, requested, source, decoded, encoded>>

Fail ==
  /\ step = 3 /\ shown # Initials
  /\ shown' = IF shown \in Explicit /\ browser THEN "brandfetch" ELSE Initials
  /\ UNCHANGED <<inputs, step, requested, source, decoded, encoded>>

Check ==
  /\ step = 3
  /\ decoded' = ("size" \in valid /\ "format" \in valid /\ "dimensions" \in valid /\ "scans" \in valid)
  /\ step' = 4
  /\ UNCHANGED <<inputs, requested, source, shown, encoded>>

Convert ==
  /\ step = 4
  /\ encoded' \in IF decoded THEN BOOLEAN ELSE {FALSE}
  /\ step' = 5
  /\ UNCHANGED <<inputs, requested, source, shown, decoded>>

Next == Sign \/ Resolve \/ Render \/ Fail \/ Check \/ Convert \/ (step = 5 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Takedown == down => (~requested /\ source = Initials /\ shown = Initials)
SpaceOnly == (requested => path = "own") /\ (source = "private" => requested /\ signedOK)
Ordered == step >= 2 /\ ~down =>
  CASE path = "own" /\ signedOK -> source = "private"
    [] ~(path = "own" /\ signedOK) /\ admin -> source = "admin"
    [] ~(path = "own" /\ signedOK) /\ ~admin /\ plaid -> source = "provider"
    [] OTHER -> source = (IF browser THEN "descriptor" ELSE Initials)
BrowserOnly == source # "brandfetch" /\ (shown = "brandfetch" => browser /\ step >= 3)
Bounded == (step >= 4 => (decoded = (valid = {"size", "format", "dimensions", "scans"})))
           /\ (encoded => decoded)
====
