---- MODULE PackageGoldens ----
VARIABLES root, folder, exempt, text, verdict
inputs == <<root, folder, exempt, text>>
vars == <<inputs, verdict>>
Roots == {"packages", "other"}
Folders == {"goldens", "src", "other"}
Literals == {"GBP", "GB", "Europe/London", "en-GB", "6 April"}

Init ==
  /\ root \in Roots
  /\ folder \in Folders
  /\ exempt \in BOOLEAN
  /\ text \in Literals \cup {"clean"}
  /\ verdict = "pending"

Check ==
  /\ verdict = "pending"
  /\ UNCHANGED inputs
  /\ LET golden == root = "packages" /\ folder = "goldens"
     IN verdict' = IF exempt \/ golden THEN "skip"
                   ELSE IF text = "clean" THEN "pass" ELSE "fail"

Next == Check \/ (verdict # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == verdict \in {"pending", "skip", "pass", "fail"}

GoldensExempt ==
  verdict # "pending" /\ root = "packages" /\ folder = "goldens" => verdict = "skip"

ScanPreserved ==
  verdict # "pending" /\ (root # "packages" \/ folder # "goldens") =>
    (verdict = "skip") = exempt

SourceGated ==
  verdict # "pending" /\ root = "packages" /\ folder = "src" /\ ~exempt =>
    verdict = IF text \in Literals THEN "fail" ELSE "pass"
====
