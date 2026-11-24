---- MODULE BrandParity ----
EXTENDS Naturals

Themes == {"light", "dark"}
MinMarkPx == 16

VARIABLES dashAssetsMatch, webAssetsMatch, emailMirrorMatch, markSizePx, cliJson, cliTty, bannerEmitted

vars == <<dashAssetsMatch, webAssetsMatch, emailMirrorMatch, markSizePx, cliJson, cliTty, bannerEmitted>>

TypeOK ==
  /\ dashAssetsMatch \in BOOLEAN
  /\ webAssetsMatch \in BOOLEAN
  /\ emailMirrorMatch \in BOOLEAN
  /\ markSizePx \in {16, 24}
  /\ cliJson \in BOOLEAN
  /\ cliTty \in BOOLEAN
  /\ bannerEmitted \in BOOLEAN

Init ==
  /\ dashAssetsMatch = TRUE
  /\ webAssetsMatch = TRUE
  /\ emailMirrorMatch = TRUE
  /\ markSizePx = 24
  /\ cliJson = FALSE
  /\ cliTty = TRUE
  /\ bannerEmitted = TRUE

RenderMark(requested) ==
  /\ requested \in {8, 16, 24}
  /\ markSizePx' = IF requested < MinMarkPx THEN MinMarkPx ELSE requested
  /\ UNCHANGED <<dashAssetsMatch, webAssetsMatch, emailMirrorMatch, cliJson, cliTty, bannerEmitted>>

RunCli(jsonFlag, ttyFlag) ==
  /\ jsonFlag \in BOOLEAN
  /\ ttyFlag \in BOOLEAN
  /\ cliJson' = jsonFlag
  /\ cliTty' = ttyFlag
  /\ bannerEmitted' = (~jsonFlag /\ ttyFlag)
  /\ UNCHANGED <<dashAssetsMatch, webAssetsMatch, emailMirrorMatch, markSizePx>>

SyncBrandAssets ==
  /\ dashAssetsMatch' = TRUE
  /\ webAssetsMatch' = TRUE
  /\ emailMirrorMatch' = TRUE
  /\ UNCHANGED <<markSizePx, cliJson, cliTty, bannerEmitted>>

Next ==
  \/ \E r \in {8, 16, 24} : RenderMark(r)
  \/ \E j \in BOOLEAN, t \in BOOLEAN : RunCli(j, t)
  \/ SyncBrandAssets

Spec == Init /\ [][Next]_vars

MarkNeverBelowMin ==
  markSizePx >= MinMarkPx

BannerSuppressedOnJsonOrNonTty ==
  (cliJson \/ ~cliTty) => ~bannerEmitted

AppsAndEmailParity ==
  dashAssetsMatch /\ webAssetsMatch /\ emailMirrorMatch

====
