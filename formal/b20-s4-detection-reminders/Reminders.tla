-------------------------- MODULE Reminders --------------------------
EXTENDS Naturals, FiniteSets

VARIABLES mode, status, confirmed, cadence, members, live, days, owner, recorded,
          stage, queued, remaining, frozen, sent, attempts, foreign

facts == <<mode, status, confirmed, cadence, members, live, days, owner>>
delivery == <<stage, queued, remaining, frozen, sent, attempts, foreign>>
vars == <<facts, recorded, delivery>>

Modes == {"off","suggest","auto"}
Statuses == {"early","mature","muted","tombstoned","dismissed"}
Bills == {"series","invoice"}
Active == status \in {"early","mature"}
Minimum == IF cadence = "annual" THEN 2 ELSE 3
Allowed == confirmed \/ (mode = "auto" /\ status = "mature" /\ members >= Minimum)
Eligible == IF ~owner \/ ~live \/ days # 3 THEN {}
            ELSE IF Active /\ Allowed THEN Bills ELSE {"invoice"}

Init ==
  /\ mode \in Modes /\ status \in Statuses /\ confirmed \in BOOLEAN
  /\ cadence \in {"annual","other"} /\ members \in 0..3
  /\ live \in BOOLEAN /\ days \in 2..4 /\ owner \in BOOLEAN
  /\ recorded = FALSE /\ stage = "posted"
  /\ queued = {} /\ remaining = Bills /\ frozen = {} /\ sent = {} /\ attempts = 0 /\ foreign = {}

Detect ==
  /\ stage = "posted"
  /\ recorded' = (owner /\ mode # "off" /\ status # "dismissed")
  /\ stage' = "ready"
  /\ UNCHANGED <<facts, queued, remaining, frozen, sent, attempts, foreign>>

Enqueue ==
  /\ stage \in {"ready","held"}
  /\ queued' = queued \cup Eligible
  /\ stage' = "held"
  /\ UNCHANGED <<facts, recorded, remaining, frozen, sent, attempts, foreign>>

Cancel ==
  /\ stage \in {"held","finished"}
  /\ \E item \in remaining : remaining' = remaining \ {item}
  /\ UNCHANGED <<facts, recorded, stage, queued, frozen, sent, attempts, foreign>>

Release ==
  /\ stage = "held"
  /\ stage' = "released"
  /\ UNCHANGED <<facts, recorded, queued, remaining, frozen, sent, attempts, foreign>>

Deliver ==
  /\ stage = "released"
  /\ frozen' = queued \cap remaining
  /\ sent' = queued \cap remaining
  /\ attempts' = IF queued \cap remaining = {} THEN 0 ELSE 1
  /\ stage' = "finished"
  /\ UNCHANGED <<facts, recorded, queued, remaining, foreign>>

Retry ==
  /\ stage = "finished"
  /\ sent' = frozen
  /\ UNCHANGED <<facts, recorded, stage, queued, remaining, frozen, attempts, foreign>>

Next == Detect \/ Enqueue \/ Cancel \/ Release \/ Deliver \/ Retry
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mode \in Modes /\ status \in Statuses /\ confirmed \in BOOLEAN
  /\ cadence \in {"annual","other"} /\ members \in 0..3
  /\ live \in BOOLEAN /\ days \in 2..4 /\ owner \in BOOLEAN /\ recorded \in BOOLEAN
  /\ stage \in {"posted","ready","held","released","finished"}
  /\ queued \subseteq Bills /\ remaining \subseteq Bills /\ sent \subseteq Bills
  /\ frozen \subseteq queued /\ attempts \in 0..1
Isolation == foreign = {} /\ (~owner => (~recorded /\ queued = {} /\ sent = {}))
Admission ==
  /\ (mode = "off" => ~recorded)
  /\ (status = "dismissed" => ~recorded)
  /\ ("series" \in queued => (Active /\ (confirmed \/ (recorded /\ mode = "auto" /\ status = "mature"))))
  /\ (stage \in {"held","released","finished"} /\ owner /\ live /\ days = 3
      /\ mode = "auto" /\ status = "mature" /\ ~confirmed
      => ("series" \in queued <=> members >= 3 \/ (cadence = "annual" /\ members = 2)))
  /\ (stage \in {"held","released","finished"} /\ owner /\ live /\ days = 3 /\ mode = "off"
      => ("invoice" \in queued /\ ("series" \in queued <=> Active /\ confirmed)))
  /\ (stage \in {"held","released","finished"} => queued = Eligible)
Timing == (days # 3 \/ ~live) => queued = {}
Quiet == stage # "finished" => (sent = {} /\ attempts = 0)
Current == stage = "finished" => sent = frozen
OneEmail == (attempts = 1 <=> Cardinality(sent) > 0)
=====================================================================
