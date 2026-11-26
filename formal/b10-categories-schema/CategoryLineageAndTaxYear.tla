---- MODULE CategoryLineageAndTaxYear ----
EXTENDS Naturals

Nodes == {"g1", "g2", "s1a", "s1b", "s2a"}
Parents == Nodes \cup {"none"}
RuleKinds == {"allowance", "attribution"}

Owner(n) ==
  IF n \in {"g1", "g2"} THEN "global"
  ELSE IF n \in {"s1a", "s1b"} THEN "space1"
  ELSE "space2"

VARIABLES
  parent,
  mappings,
  ruleKind,
  hasLimit,
  hasCurrency,
  hasAttribution,
  currencyIsXXX

vars == <<parent, mappings, ruleKind, hasLimit, hasCurrency, hasAttribution, currencyIsXXX>>

Step(p, n) == IF n = "none" THEN "none" ELSE p[n]

Reaches(p, start, target) ==
  LET
    s1 == Step(p, start)
    s2 == Step(p, s1)
    s3 == Step(p, s2)
    s4 == Step(p, s3)
    s5 == Step(p, s4)
  IN target \in {s1, s2, s3, s4, s5}

TypeOK ==
  /\ parent \in [Nodes -> Parents]
  /\ mappings \subseteq Nodes
  /\ ruleKind \in RuleKinds
  /\ hasLimit \in BOOLEAN
  /\ hasCurrency \in BOOLEAN
  /\ hasAttribution \in BOOLEAN
  /\ currencyIsXXX \in BOOLEAN

NoCrossSpaceOrGlobalToSpaceParent ==
  \A n \in Nodes:
    parent[n] # "none" =>
      /\ (Owner(n) = "global" => Owner(parent[n]) = "global")
      /\ (Owner(n) # "global" => Owner(parent[n]) \in {"global", Owner(n)})

NoCategoryCycle ==
  \A n \in Nodes: ~Reaches(parent, n, n)

MappingsTargetGlobalsOnly ==
  \A n \in mappings: Owner(n) = "global"

TaxRulePairingSound ==
  /\ ~currencyIsXXX
  /\ (ruleKind = "allowance" => (hasLimit /\ hasCurrency /\ ~hasAttribution))
  /\ (ruleKind = "attribution" => (~hasLimit /\ ~hasCurrency /\ hasAttribution))

Init ==
  /\ parent = [n \in Nodes |-> "none"]
  /\ mappings = {}
  /\ ruleKind = "allowance"
  /\ hasLimit = TRUE
  /\ hasCurrency = TRUE
  /\ hasAttribution = FALSE
  /\ currencyIsXXX = FALSE

SetParent(child, par) ==
  /\ (par = "none" \/
      (/\ par # child
       /\ ~Reaches(parent, par, child)
       /\ (Owner(child) = "global" => Owner(par) = "global")
       /\ (Owner(child) # "global" => Owner(par) \in {"global", Owner(child)})))
  /\ parent' = [parent EXCEPT ![child] = par]
  /\ UNCHANGED <<mappings, ruleKind, hasLimit, hasCurrency, hasAttribution, currencyIsXXX>>

AttachMapping(cat) ==
  /\ Owner(cat) = "global"
  /\ mappings' = mappings \cup {cat}
  /\ UNCHANGED <<parent, ruleKind, hasLimit, hasCurrency, hasAttribution, currencyIsXXX>>

WriteTaxRule(k, lim, cur, attr, xxx) ==
  /\ ~xxx
  /\ ( (k = "allowance" /\ lim /\ cur /\ ~attr)
       \/ (k = "attribution" /\ ~lim /\ ~cur /\ attr) )
  /\ ruleKind' = k
  /\ hasLimit' = lim
  /\ hasCurrency' = cur
  /\ hasAttribution' = attr
  /\ currencyIsXXX' = xxx
  /\ UNCHANGED <<parent, mappings>>

Next ==
  \/ \E c \in Nodes, p \in Parents: SetParent(c, p)
  \/ \E c \in Nodes: AttachMapping(c)
  \/ \E k \in RuleKinds, lim \in BOOLEAN, cur \in BOOLEAN, attr \in BOOLEAN, xxx \in BOOLEAN:
       WriteTaxRule(k, lim, cur, attr, xxx)

Spec == Init /\ [][Next]_vars

====
