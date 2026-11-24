---- MODULE GalleryGates ----
EXTENDS Naturals

Environments == {"unset", "development", "preview", "production"}

VARIABLES
  vercelEnv,
  isPlatformAdmin,
  galleryAllowed,
  missingTokens,
  galleryRendered,
  isFirstPaint,
  prefersReducedMotion,
  chartAnimated

vars == <<vercelEnv, isPlatformAdmin, galleryAllowed, missingTokens, galleryRendered, isFirstPaint, prefersReducedMotion, chartAnimated>>

TypeOK ==
  /\ vercelEnv \in Environments
  /\ isPlatformAdmin \in BOOLEAN
  /\ galleryAllowed \in BOOLEAN
  /\ missingTokens \in 0..2
  /\ galleryRendered \in BOOLEAN
  /\ isFirstPaint \in BOOLEAN
  /\ prefersReducedMotion \in BOOLEAN
  /\ chartAnimated \in BOOLEAN

Init ==
  /\ vercelEnv = "unset"
  /\ isPlatformAdmin = FALSE
  /\ galleryAllowed = TRUE
  /\ missingTokens = 0
  /\ galleryRendered = FALSE
  /\ isFirstPaint = TRUE
  /\ prefersReducedMotion = TRUE
  /\ chartAnimated = FALSE

CheckAccess ==
  /\ \E env \in Environments, admin \in BOOLEAN:
       /\ vercelEnv' = env
       /\ isPlatformAdmin' = admin
       /\ galleryAllowed' = (env /= "production" \/ admin)
  /\ UNCHANGED <<missingTokens, galleryRendered, isFirstPaint, prefersReducedMotion, chartAnimated>>

RenderGallery ==
  /\ \E missing \in 0..2:
       /\ missingTokens' = missing
       /\ galleryRendered' = (galleryAllowed /\ missing = 0)
  /\ UNCHANGED <<vercelEnv, isPlatformAdmin, galleryAllowed, isFirstPaint, prefersReducedMotion, chartAnimated>>

EvaluateChartMotion ==
  /\ \E first \in BOOLEAN, reduced \in BOOLEAN:
       /\ isFirstPaint' = first
       /\ prefersReducedMotion' = reduced
       /\ chartAnimated' = (~first /\ ~reduced)
  /\ UNCHANGED <<vercelEnv, isPlatformAdmin, galleryAllowed, missingTokens, galleryRendered>>

Next == CheckAccess \/ RenderGallery \/ EvaluateChartMotion

Spec == Init /\ [][Next]_vars

ProductionRequiresAdmin ==
  (vercelEnv = "production" /\ galleryAllowed) => isPlatformAdmin

GalleryTokenSetComplete ==
  galleryRendered => (missingTokens = 0)

ChartMotionGuarded ==
  chartAnimated => (~isFirstPaint /\ ~prefersReducedMotion)

====
