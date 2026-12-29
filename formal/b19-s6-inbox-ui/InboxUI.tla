---- MODULE InboxUI ----
EXTENDS Naturals

VARIABLES rights, eligible, authority, stage, rows, dispatched,
          version, audit, notice, source, complete, blocked, senderAudit
facts == <<rights, eligible, authority>>
creation == <<stage, rows, dispatched>>
rotation == <<version, audit, notice>>
onboarding == <<source, complete>>
sender == <<blocked, senderAudit>>
vars == <<facts, creation, rotation, onboarding, sender>>
Both == {"inbox.write", "transactions.write"}
Owner == {"owner", "aal2", "confirmed"}
Linked == {"transaction", "attachment", "matched"}
Stamp(n) == [rotatedAt |-> n]

Init ==
  /\ rights \in SUBSET Both /\ eligible \in BOOLEAN /\ authority \in SUBSET Owner
  /\ stage = "ready" /\ rows = {} /\ dispatched = FALSE
  /\ version = 0 /\ audit = {} /\ notice = {}
  /\ source = "upload" /\ complete = FALSE
  /\ blocked = FALSE /\ senderAudit = {}

Insert ==
  /\ stage = "ready" /\ eligible
  /\ rights = Both
  /\ stage' = "inserted"
  /\ UNCHANGED <<facts, rows, dispatched, rotation, onboarding, sender>>

Link ==
  /\ stage = "inserted" /\ stage' = "linked"
  /\ UNCHANGED <<facts, rows, dispatched, rotation, onboarding, sender>>

Rollback ==
  /\ stage \in {"inserted", "linked"} /\ stage' = "failed"
  /\ UNCHANGED <<facts, rows, dispatched, rotation, onboarding, sender>>

ReadAndCommit ==
  /\ stage = "linked"
  /\ stage' = "visible" /\ rows' = Linked
  /\ UNCHANGED <<facts, dispatched, rotation, onboarding, sender>>

Dispatch ==
  /\ stage = "visible" /\ ~dispatched /\ dispatched' = TRUE
  /\ UNCHANGED <<facts, rows, stage, rotation, onboarding, sender>>

Rotate ==
  /\ authority = Owner /\ version < 2
  /\ version' = version + 1
  /\ audit' = audit \cup {Stamp(version')}
  /\ notice' = notice \cup {Stamp(version')}
  /\ UNCHANGED <<facts, creation, onboarding, sender>>

Receive ==
  /\ source' = "email" /\ complete' = TRUE
  /\ UNCHANGED <<facts, creation, rotation, sender>>

SetBlock ==
  /\ blocked' = ~blocked
  /\ senderAudit' = {[blockId |-> 1, blocked |-> blocked']}
  /\ UNCHANGED <<facts, creation, rotation, onboarding>>

Next == Insert \/ Link \/ Rollback \/ ReadAndCommit \/ Dispatch \/ Rotate \/ Receive \/ SetBlock
Spec == Init /\ [][Next]_vars
TypeOK == stage \in {"ready", "inserted", "linked", "visible", "failed"}
          /\ version \in 0..2 /\ source \in {"upload", "email"} /\ blocked \in BOOLEAN
Authorised == stage # "ready" => (rights = Both /\ eligible)
Atomic == rows = (IF stage = "visible" THEN Linked ELSE {})
AfterCommit == dispatched => rows = Linked
OwnerOnly == version > 0 => authority = Owner
PrivateRotation == audit = {Stamp(n) : n \in 1..version} /\ notice = audit
SenderPrivacy == senderAudit = {} \/ senderAudit = {[blockId |-> 1, blocked |-> blocked]}
EmailOnly == complete = (source = "email")
====
