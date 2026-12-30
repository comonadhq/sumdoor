---- MODULE DeployBuild ----
EXTENDS Naturals

CONSTANTS Builds, Paths

VARIABLES changed, diffKnown, defects, fate, selected, job, verdict
vars == <<changed, diffKnown, defects, fate, selected, job, verdict>>

Init ==
  /\ changed \in SUBSET Paths
  /\ diffKnown \in BOOLEAN
  /\ defects \in SUBSET (Builds \cap changed)
  /\ fate \in {"runs", "cancelled", "skipped"}
  /\ selected = {} /\ job = "waiting" /\ verdict = "pending"

Plan ==
  /\ job = "waiting"
  /\ selected' = IF diffKnown THEN changed \cap Builds ELSE Builds
  /\ job' = IF selected' = {} THEN "skipped" ELSE "planned"
  /\ UNCHANGED <<changed, diffKnown, defects, fate, verdict>>

Build ==
  /\ job = "planned"
  /\ job' = IF fate # "runs" THEN fate
            ELSE IF defects \cap selected # {} THEN "failure" ELSE "success"
  /\ UNCHANGED <<changed, diffKnown, defects, fate, selected, verdict>>

Judge ==
  /\ verdict = "pending" /\ job \notin {"waiting", "planned"}
  /\ verdict' = IF job = "success" \/ (job = "skipped" /\ selected = {})
                THEN "pass" ELSE "fail"
  /\ UNCHANGED <<changed, diffKnown, defects, fate, selected, job>>

Next == Plan \/ Build \/ Judge \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ changed \subseteq Paths /\ defects \subseteq Builds /\ selected \subseteq Builds
  /\ diffKnown \in BOOLEAN /\ fate \in {"runs", "cancelled", "skipped"}
  /\ job \in {"waiting", "planned", "skipped", "success", "failure", "cancelled"}
  /\ verdict \in {"pending", "pass", "fail"}
DefectStops == verdict = "pass" => defects = {}
UnknownDiffBuildsAll == (job # "waiting" /\ ~diffKnown) => selected = Builds
UnreadPathBuildsNothing ==
  (job # "waiting" /\ diffKnown /\ changed \cap Builds = {}) => job = "skipped"
SkippedJobPasses == (verdict = "fail" /\ selected = {}) => job # "skipped"
SkippedBuildStops == (verdict = "pass" /\ job = "skipped") => selected = {}
CancelledJobStops == (fate = "cancelled" /\ selected # {}) => verdict # "pass"
====
