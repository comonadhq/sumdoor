---- MODULE MarketDefaults ----
CONSTANT MatchPadded

VARIABLES path, text, baseline, verdict
vars == <<path, text, baseline, verdict>>

Paths == {"tracked", "untracked", "exempt"}
Quoted == {"currency", "country", "zone", "locale"}
Ordinary == Quoted \cup {"6 April"}
Clean == {"none", "16 April", "26 April"}
Samples == Ordinary \cup Clean \cup {"06 April"}
Baselines == {"empty", "stale", "matching"}

Init ==
  /\ path \in Paths
  /\ text \in Samples
  /\ baseline \in Baselines
  /\ verdict = "pending"

Check ==
  /\ verdict = "pending"
  /\ UNCHANGED <<path, text, baseline>>
  /\ LET padded == MatchPadded /\ text = "06 April"
         hit == path # "exempt" /\ (text \in Ordinary \/ padded)
     IN verdict' = IF hit \/ baseline # "empty" THEN "fail" ELSE "pass"

Next == Check \/ (verdict # "pending" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ path \in Paths
  /\ text \in Samples
  /\ baseline \in Baselines
  /\ verdict \in {"pending", "pass", "fail"}

RefusesLiterals ==
  verdict = "pass" /\ path # "exempt" => text \notin Ordinary

RefusesPaddedDate ==
  verdict = "pass" /\ path # "exempt" => text # "06 April"

RequiresEmptyBaseline == verdict = "pass" => baseline = "empty"

AllowsClean ==
  verdict = "fail" /\ baseline = "empty" => path # "exempt" /\ text \notin Clean

====
