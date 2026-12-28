---- MODULE Delivery ----
EXTENDS Naturals, FiniteSets

Workers == {1, 2}
Leader == 1
MaxAttempts == 6
Window == 23
VARIABLES state, owner, phase, members, snapshot, first, age, attempts,
          receipts, lastAge, result, finished
vars == <<state, owner, phase, members, snapshot, first, age, attempts,
          receipts, lastAge, result, finished>>

Init ==
  /\ state = "pending" /\ owner = 0 /\ phase = "idle"
  /\ members = {Leader} /\ snapshot = {}
  /\ first = 0 /\ age = 0 /\ attempts = 0
  /\ receipts = {} /\ lastAge = 0 /\ result = "none" /\ finished = FALSE

Join ==
  /\ state = "pending" /\ first = 0 /\ phase = "idle" /\ members = {Leader}
  /\ members' = members \cup {2}
  /\ UNCHANGED <<state, owner, phase, snapshot, first, age, attempts,
                 receipts, lastAge, result, finished>>

Claim(w) ==
  /\ state = "pending" /\ phase = "idle" /\ attempts < MaxAttempts
  /\ owner' = w /\ phase' = "tx1"
  /\ UNCHANGED <<state, members, snapshot, first, age, attempts,
                 receipts, lastAge, result, finished>>

Decline ==
  /\ phase = "tx1"
  /\ state' = IF age >= Window THEN "failed" ELSE "skipped"
  /\ phase' = "idle" /\ owner' = 0 /\ finished' = TRUE
  /\ UNCHANGED <<members, snapshot, first, age, attempts, receipts, lastAge, result>>

Commit ==
  /\ phase = "tx1" /\ age < Window
  /\ state' = "sending" /\ phase' = "committed"
  /\ first' = IF first = 0 THEN attempts + 1 ELSE first
  /\ snapshot' = IF first = 0 THEN members ELSE snapshot
  /\ attempts' = attempts + 1
  /\ UNCHANGED <<owner, members, age, receipts, lastAge, result, finished>>

Tick ==
  /\ first # 0 /\ ~finished /\ age < Window
  /\ age' \in {22, 23} \ {age}
  /\ UNCHANGED <<state, owner, phase, members, snapshot, first, attempts,
                 receipts, lastAge, result, finished>>

Transport ==
  /\ phase = "committed" /\ age < Window
  /\ phase' = "transport" /\ lastAge' = age
  /\ receipts' = receipts \cup {<<Leader, snapshot, first>>}
  /\ UNCHANGED <<state, owner, members, snapshot, first, age, attempts, result, finished>>

Assess ==
  /\ phase \in {"committed", "transport"}
  /\ phase' = "tx2"
  /\ result' \in IF phase = "transport" THEN {"sent", "concurrent", "conflict", "failed"}
                   ELSE IF age >= Window THEN {"stale"} ELSE {"failed"}
  /\ UNCHANGED <<state, owner, members, snapshot, first, age, attempts,
                 receipts, lastAge, finished>>

Finish ==
  LET retry == result = "concurrent" /\ attempts < MaxAttempts IN
  /\ phase = "tx2"
  /\ state' = IF retry THEN "pending"
               ELSE IF result = "sent" THEN "sent" ELSE "failed"
  /\ finished' = ~retry
  /\ phase' = "idle" /\ owner' = 0 /\ result' = "none"
  /\ UNCHANGED <<members, snapshot, first, age, attempts, receipts, lastAge>>

Next ==
  \/ Join \/ (\E w \in Workers : Claim(w)) \/ Decline \/ Commit \/ Tick
  \/ Transport \/ Assess \/ Finish
  \/ (finished /\ UNCHANGED vars)

CommittedSend == phase = "transport" => state = "sending" /\ owner \in Workers
SingleClaim == (phase = "idle") <=> (owner = 0)
FrozenGroup == first # 0 => first = 1 /\ snapshot = members
SameRequest == receipts \subseteq {<<Leader, members, 1>>}
BeforeDeadline == lastAge < Window
BoundedRetries == attempts <= MaxAttempts /\ (state = "pending" => attempts < MaxAttempts)
TerminalTime == finished <=> state \in {"sent", "failed", "skipped"}

Spec == Init /\ [][Next]_vars
====
