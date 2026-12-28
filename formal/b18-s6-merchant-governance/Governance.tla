---- MODULE Governance ----
EXTENDS Naturals, FiniteSets

VARIABLES principal, confirmed, decision, permitted, locked, overridden,
          seen, stage, count, alias, evidence, audit, publicLogo, privateLogo,
          removed, changed, notices, broadcasts, actor

input == <<principal, confirmed, decision, permitted, locked, overridden, seen>>
state == <<alias, evidence, audit, publicLogo, privateLogo, removed>>
effects == <<changed, notices, broadcasts, actor>>
vars == <<input, stage, count, state, effects>>
Spaces == {1, 2, 3}
Affected == {1, 2}
Submission == decision \in {"approve","reject"}
Logo == decision \in {"takedown","lift"}
Retire == decision \in {"invalid","erasure"}
Committed == stage \in {"committed","sent"}

Init ==
  /\ principal \in {"owner","aal1","governor","support","key","oauth"}
  /\ decision \in {"approve","reject","rename","upload","invalid","erasure","takedown","lift"}
  /\ confirmed \in BOOLEAN /\ permitted \in BOOLEAN
  /\ locked \in BOOLEAN /\ overridden \in BOOLEAN
  /\ seen \in SUBSET Spaces
  /\ stage = "request" /\ count = {}
  /\ alias = FALSE /\ evidence = Submission /\ audit = {}
  /\ publicLogo = (decision # "lift") /\ privateLogo = TRUE /\ removed = FALSE
  /\ changed = FALSE /\ notices = {} /\ broadcasts = {} /\ actor = "none"

Review ==
  /\ stage = "request"
  /\ LET admin == principal = "governor"
     IN /\ count' = IF admin /\ Cardinality(seen) >= 3 THEN {Cardinality(seen)} ELSE {}
        /\ stage' = IF admin /\ confirmed /\ (decision # "upload" \/ permitted)
                    THEN "write" ELSE "denied"
  /\ UNCHANGED <<input,state,effects>>

SaveAlias ==
  /\ stage = "write" /\ stage' = "prepared"
  /\ alias' = (decision = "approve")
  /\ UNCHANGED <<input,count,evidence,audit,publicLogo,privateLogo,removed,effects>>

Commit ==
  /\ stage = "prepared" /\ stage' = "committed"
  /\ evidence' = FALSE /\ audit' = {"humanId","targetId"}
  /\ publicLogo' = ~(Retire \/ Logo)
  /\ privateLogo' = ~Retire /\ removed' = (decision = "erasure")
  /\ UNCHANGED <<input,count,alias,effects>>

Rollback ==
  /\ stage = "prepared" /\ stage' = "aborted" /\ alias' = FALSE
  /\ UNCHANGED <<input,count,evidence,audit,publicLogo,privateLogo,removed,effects>>

Deliver ==
  /\ stage = "committed" /\ stage' = "sent"
  /\ notices' = IF Submission THEN {1} ELSE {}
  /\ broadcasts' = IF Logo THEN Affected ELSE {}
  /\ changed' = (decision = "rename" /\ ~locked /\ ~overridden)
  /\ actor' = IF Logo THEN "none" ELSE "platform"
  /\ UNCHANGED <<input,count,state>>

Next == Review \/ SaveAlias \/ Commit \/ Rollback \/ Deliver
        \/ (stage \in {"denied","aborted","sent"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Authorized == Committed => principal = "governor" /\ confirmed
                            /\ (decision = "upload" => permitted)
Private == (count # {} => principal = "governor" /\ count = {Cardinality(seen)} /\ Cardinality(seen) >= 3)
           /\ (audit = IF Committed THEN {"humanId","targetId"} ELSE {})
           /\ actor # "humanId"
Decided == (Submission => evidence = ~Committed)
           /\ (decision = "approve" /\ ~evidence => alias)
           /\ (stage = "prepared" /\ decision = "approve" => alias /\ evidence)
           /\ (stage = "aborted" => ~alias)
           /\ (removed = (Committed /\ decision = "erasure"))
           /\ (Committed /\ Retire => ~publicLogo /\ ~privateLogo)
Delivery == (notices = IF stage = "sent" /\ Submission THEN {1} ELSE {})
            /\ (broadcasts = IF stage = "sent" /\ Logo THEN Affected ELSE {})
            /\ (Logo => actor = "none" /\ privateLogo /\ (Committed => ~publicLogo))
            /\ (stage = "aborted" => ~changed /\ actor = "none")
Followers == changed = (stage = "sent" /\ decision = "rename" /\ ~locked /\ ~overridden)
====
