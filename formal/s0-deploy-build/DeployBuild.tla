---- MODULE DeployBuild ----
EXTENDS Naturals

CONSTANTS Builds, Paths

VARIABLES changed, diffKnown, defects, stopped, selected, job, verdict
vars == <<changed, diffKnown, defects, stopped, selected, job, verdict>>

Init ==
  /\ changed \in SUBSET Paths
  /\ diffKnown \in BOOLEAN
  /\ defects \in SUBSET (Builds \cap changed)
  /\ stopped \in BOOLEAN
  /\ selected = {} /\ job = "waiting" /\ verdict = "pending"

Plan ==
  /\ job = "waiting"
  /\ selected' = IF diffKnown THEN changed \cap Builds ELSE Builds
  /\ job' = IF selected' = {} THEN "skipped" ELSE "planned"
  /\ UNCHANGED <<changed, diffKnown, defects, stopped, verdict>>

Build ==
  /\ job = "planned"
  /\ job' = IF stopped THEN "cancelled"
            ELSE IF defects \cap selected # {} THEN "failure" ELSE "success"
  /\ UNCHANGED <<changed, diffKnown, defects, stopped, selected, verdict>>

Judge ==
  /\ verdict = "pending" /\ job \notin {"waiting", "planned"}
  /\ verdict' = IF job = "success" \/ (job = "skipped" /\ selected = {})
                THEN "pass" ELSE "fail"
  /\ UNCHANGED <<changed, diffKnown, defects, stopped, selected, job>>

Next == Plan \/ Build \/ Judge \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ changed \subseteq Paths /\ defects \subseteq Builds /\ selected \subseteq Builds
  /\ diffKnown \in BOOLEAN /\ stopped \in BOOLEAN
  /\ job \in {"waiting", "planned", "skipped", "success", "failure", "cancelled"}
  /\ verdict \in {"pending", "pass", "fail"}
DefectStops == verdict = "pass" => defects = {}
UnknownDiffBuildsAll == (job # "waiting" /\ ~diffKnown) => selected = Builds
UnreadPathBuildsNothing ==
  (job # "waiting" /\ diffKnown /\ changed \cap Builds = {}) => job = "skipped"
SkippedJobPasses == (verdict = "fail") => job # "skipped"
CancelledJobStops == (verdict # "pending" /\ job = "cancelled") => verdict = "fail"
====
