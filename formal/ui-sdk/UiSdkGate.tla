---- MODULE UiSdkGate ----
EXTENDS FiniteSets

AllowedPackages == {"ui-sdk-core", "ui-sdk-react"}
ForbiddenPackages == {"radix-ui", "cmdk", "sonner", "tw-animate-css"}
AllPackages == AllowedPackages \cup ForbiddenPackages

InteractiveComponents == {"button", "select", "dialog", "sheet", "command", "toaster"}
PrimitiveBackings == {"ui-sdk", "legacy", "unbacked"}

CallerSlots == {"trigger", "country-field", "table-handle", "hidden-next"}
ControlKinds == {"ui-sdk-primitive", "hidden-input", "bare-native", "as-child", "hand-rolled-role"}

LayerStates == {"ui-sdk-before-tw", "missing-layer", "after-tw", "web-css-imported"}

VARIABLES
  manifestPackages,
  componentBacking,
  callerControl,
  layerState

vars == <<manifestPackages, componentBacking, callerControl, layerState>>

Init ==
  /\ manifestPackages = AllowedPackages
  /\ componentBacking = [c \in InteractiveComponents |-> "ui-sdk"]
  /\ callerControl = [s \in CallerSlots |->
       IF s = "hidden-next" THEN "hidden-input" ELSE "ui-sdk-primitive"]
  /\ layerState = "ui-sdk-before-tw"

AddManifestPackage(pkg) ==
  /\ pkg \in AllPackages
  /\ pkg \in AllowedPackages
  /\ manifestPackages' = manifestPackages \cup {pkg}
  /\ UNCHANGED <<componentBacking, callerControl, layerState>>

UpdatePrimitive(comp, backing) ==
  /\ comp \in InteractiveComponents
  /\ backing \in PrimitiveBackings
  /\ backing = "ui-sdk"
  /\ componentBacking' = [componentBacking EXCEPT ![comp] = backing]
  /\ UNCHANGED <<manifestPackages, callerControl, layerState>>

UpdateCallerControl(slot, kind) ==
  /\ slot \in CallerSlots
  /\ kind \in ControlKinds
  /\ IF slot = "hidden-next"
       THEN kind \in {"hidden-input", "ui-sdk-primitive"}
       ELSE kind = "ui-sdk-primitive"
  /\ callerControl' = [callerControl EXCEPT ![slot] = kind]
  /\ UNCHANGED <<manifestPackages, componentBacking, layerState>>

UpdateGlobalsLayer(state) ==
  /\ state \in LayerStates
  /\ state = "ui-sdk-before-tw"
  /\ layerState' = state
  /\ UNCHANGED <<manifestPackages, componentBacking, callerControl>>

Next ==
  \/ \E p \in AllPackages : AddManifestPackage(p)
  \/ \E c \in InteractiveComponents, b \in PrimitiveBackings : UpdatePrimitive(c, b)
  \/ \E s \in CallerSlots, k \in ControlKinds : UpdateCallerControl(s, k)
  \/ \E l \in LayerStates : UpdateGlobalsLayer(l)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ manifestPackages \subseteq AllPackages
  /\ \A c \in InteractiveComponents : componentBacking[c] \in PrimitiveBackings
  /\ \A s \in CallerSlots : callerControl[s] \in ControlKinds
  /\ layerState \in LayerStates

ManifestsClean ==
  /\ AllowedPackages \subseteq manifestPackages
  /\ manifestPackages \cap ForbiddenPackages = {}

PrimitivesBacked ==
  \A c \in InteractiveComponents : componentBacking[c] = "ui-sdk"

ControlsUsePrimitives ==
  \A s \in CallerSlots :
    IF s = "hidden-next"
      THEN callerControl[s] \in {"hidden-input", "ui-sdk-primitive"}
      ELSE callerControl[s] = "ui-sdk-primitive"

LayerOrderValid ==
  layerState = "ui-sdk-before-tw"

====
