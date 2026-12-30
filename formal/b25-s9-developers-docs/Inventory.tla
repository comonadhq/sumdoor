---- MODULE Inventory ----

Read == "reports.sankey"
Write == "duplicates.merge"
Private == "developer.apiKeys.create"
Ids == {Read, Write, Private}

VARIABLES stage, rest, tools, invalid, mismatch, exceptions, published
inputs == <<rest, tools, invalid, mismatch, exceptions>>
vars == <<stage, inputs, published>>

Init ==
  /\ stage = "inspect"
  /\ rest \in SUBSET Ids
  /\ tools \in SUBSET Ids
  /\ invalid \in BOOLEAN
  /\ mismatch \in SUBSET Ids
  /\ exceptions \in SUBSET Ids
  /\ published = {}

Inspect ==
  /\ stage = "inspect"
  /\ UNCHANGED inputs
  /\ IF /\ ~invalid
        /\ rest # {}
        /\ rest = tools
        /\ exceptions \subseteq tools
        /\ rest \cap mismatch = {}
        /\ Private \notin rest
     THEN /\ stage' = "publish"
          /\ published' = rest
     ELSE /\ stage' = "reject"
          /\ published' = {}

Next == Inspect \/ (stage # "inspect" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stage \in {"inspect", "publish", "reject"}
  /\ rest \subseteq Ids /\ tools \subseteq Ids /\ published \subseteq Ids
  /\ invalid \in BOOLEAN /\ mismatch \subseteq Ids /\ exceptions \subseteq Ids

PublicOnly == Private \notin published
ExactPairs == IF stage = "publish"
              THEN /\ published = rest /\ published = tools /\ published # {}
                   /\ exceptions \subseteq published
                   /\ ~invalid /\ published \cap mismatch = {}
              ELSE published = {}
Complete == (stage # "inspect" /\ ~invalid /\ rest # {} /\ rest = tools
             /\ rest \subseteq {Read, Write} /\ exceptions \subseteq rest
             /\ \A id \in tools : id \notin mismatch) => published = tools
====
