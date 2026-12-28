---- MODULE Delivery ----
EXTENDS Naturals, FiniteSets

Workers == {1, 2}
Leader == 1
MaxAttempts == 6
Window == 23
VARIABLES state, owner, phase, members, snapshot, first, age, attempts,
          receipts, lastAge, result, finished, versions, linkKeyVersion
vars == <<state, owner, phase, members, snapshot, first, age, attempts,
          receipts, lastAge, result, finished, versions, linkKeyVersion>>

CurrentVersion == IF 2 \in versions THEN 2 ELSE 1

Init ==
  /\ state = "pending" /\ owner = 0 /\ phase = "idle"
  /\ members = {Leader} /\ snapshot = {}
  /\ first = 0 /\ age = 0 /\ attempts = 0
  /\ versions = {1} /\ linkKeyVersion = 0
  /\ receipts = {} /\ lastAge = 0 /\ result = "none" /\ finished = FALSE

Rotate ==
  /\ state = "pending" /\ phase = "idle" /\ versions # {2}
  /\ versions' = IF versions = {1} THEN {1, 2} ELSE {2}
  /\ UNCHANGED <<state, owner, phase, members, snapshot, first, age, attempts,
                 receipts, lastAge, result, finished, linkKeyVersion>>

Join ==
  /\ state = "pending" /\ first = 0 /\ phase = "idle" /\ members = {Leader}
  /\ members' = members \cup {2}
  /\ UNCHANGED <<state, owner, phase, snapshot, first, age, attempts,
                 receipts, lastAge, result, finished, versions, linkKeyVersion>>

Claim(w) ==
  /\ state = "pending" /\ phase = "idle" /\ attempts < MaxAttempts
  /\ owner' = w /\ phase' = "tx1"
  /\ UNCHANGED <<state, members, snapshot, first, age, attempts,
                 receipts, lastAge, result, finished, versions, linkKeyVersion>>

Decline ==
  /\ phase = "tx1"
  /\ state' = IF age >= Window THEN "failed" ELSE "skipped"
  /\ phase' = "idle" /\ owner' = 0 /\ finished' = TRUE
  /\ UNCHANGED <<members, snapshot, first, age, attempts, receipts, lastAge, result,
                 versions, linkKeyVersion>>

Commit ==
  /\ phase = "tx1" /\ age < Window
  /\ state' = "sending" /\ phase' = "committed"
  /\ first' = IF first = 0 THEN attempts + 1 ELSE first
  /\ snapshot' = IF first = 0 THEN members ELSE snapshot
  /\ linkKeyVersion' = IF linkKeyVersion = 0 THEN CurrentVersion ELSE linkKeyVersion
  /\ attempts' = attempts + 1
  /\ UNCHANGED <<owner, members, age, receipts, lastAge, result, finished, versions>>

Tick ==
  /\ first # 0 /\ ~finished /\ age < Window
  /\ age' \in {22, 23} \ {age}
  /\ UNCHANGED <<state, owner, phase, members, snapshot, first, attempts,
                 receipts, lastAge, result, finished, versions, linkKeyVersion>>

Transport ==
  /\ phase = "committed" /\ age < Window
  /\ linkKeyVersion \in versions
  /\ phase' = "transport" /\ lastAge' = age
  /\ receipts' = receipts \cup {<<Leader, snapshot, first, linkKeyVersion>>}
  /\ UNCHANGED <<state, owner, members, snapshot, first, age, attempts, result, finished,
                 versions, linkKeyVersion>>

Assess ==
  /\ phase \in {"committed", "transport"}
  /\ phase' = "tx2"
  /\ result' \in IF phase = "transport" THEN {"sent", "concurrent", "conflict", "failed"}
                   ELSE IF age >= Window THEN {"stale"} ELSE {"failed"}
  /\ UNCHANGED <<state, owner, members, snapshot, first, age, attempts,
                 receipts, lastAge, finished, versions, linkKeyVersion>>

Finish ==
  LET retry == result = "concurrent" /\ attempts < MaxAttempts IN
  /\ phase = "tx2"
  /\ state' = IF retry THEN "pending"
               ELSE IF result = "sent" THEN "sent" ELSE "failed"
  /\ finished' = ~retry
  /\ phase' = "idle" /\ owner' = 0 /\ result' = "none"
  /\ UNCHANGED <<members, snapshot, first, age, attempts, receipts, lastAge,
                 versions, linkKeyVersion>>

Next ==
  \/ Join \/ (\E w \in Workers : Claim(w)) \/ Decline \/ Commit \/ Tick
  \/ Rotate \/ Transport \/ Assess \/ Finish
  \/ (finished /\ UNCHANGED vars)

CommittedSend == phase = "transport" => state = "sending" /\ owner \in Workers
SingleClaim == (phase = "idle") <=> (owner = 0)
FrozenGroup == first # 0 => first = 1 /\ snapshot = members
SameRequest == receipts \subseteq {<<Leader, members, 1, linkKeyVersion>>}
BeforeDeadline == lastAge < Window
BoundedRetries == attempts <= MaxAttempts /\ (state = "pending" => attempts < MaxAttempts)
TerminalTime == finished <=> state \in {"sent", "failed", "skipped"}

Spec == Init /\ [][Next]_vars
====
