---- MODULE History ----
EXTENDS Integers, FiniteSets

Accounts == {"asset", "debt"}
Evidence == {"disabled", "history_shallow", "no_balance", "missing_rate", "known"}
Runs == {"running", "failed", "committed"}

VARIABLES facts, asset, wrapped, disclose, run, answer
inputs == <<facts, asset, wrapped, disclose, run>>
vars == <<inputs, answer>>

Enabled == {a \in Accounts : facts[a] # "disabled"}
Covered == {a \in Enabled : facts[a] = "known"}
Status == CASE run = "running" -> "updating"
            [] run = "failed" -> "failed"
            [] OTHER -> "settled"
Base == IF run = "committed" THEN "new" ELSE "previous"
Rate == IF Base = "previous" THEN 2 ELSE 3
Assets == IF "asset" \in Covered THEN asset * Rate ELSE 0
Debt == IF "debt" \in Covered THEN 2 * Rate ELSE 0
Group == IF wrapped THEN "cash" ELSE "savings"

Init ==
  /\ facts \in [Accounts -> Evidence]
  /\ asset \in {0, 2, 4}
  /\ wrapped \in BOOLEAN
  /\ disclose \in BOOLEAN
  /\ run \in Runs
  /\ answer = [state |-> "start"]

Observe ==
  /\ answer.state = "start"
  /\ UNCHANGED inputs
  /\ answer' =
      IF Enabled = {} THEN [state |-> "empty"]
      ELSE IF Covered = {} THEN [state |-> "not_available", causes |-> {facts[a] : a \in Enabled}]
      ELSE [state |-> IF Covered = Enabled THEN "ready" ELSE "partial",
            ids |-> IF disclose THEN Covered ELSE {},
            covered |-> Cardinality(Covered),
            base |-> Base, switch |-> Status,
            groups |-> [cash |-> IF wrapped THEN Assets ELSE 0,
                        savings |-> IF wrapped THEN 0 ELSE Assets,
                        loan |-> -Debt],
            total |-> Assets - Debt,
            comparable |-> Covered = Enabled]

Next == Observe \/ (answer.state # "start" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
Priced == answer.state \in {"ready", "partial"}
TypeOK ==
  /\ answer.state \in {"start", "empty", "not_available", "ready", "partial"}
  /\ (Priced => answer.total \in Int /\ answer.ids \subseteq Accounts)
NoInventedBalance ==
  answer.state # "start" =>
    /\ (answer.state = "empty" <=> Enabled = {})
    /\ ("total" \in DOMAIN answer <=> Covered # {})
    /\ (answer.state = "not_available" => "known" \notin answer.causes)
    /\ (Priced => answer.covered = Cardinality(Covered))
CompleteComparison ==
  Priced => (answer.comparable <=> \A a \in Enabled : facts[a] = "known")
GroupTotals ==
  Priced =>
    /\ answer.groups[Group] = Assets
    /\ answer.total = answer.groups.cash + answer.groups.savings + answer.groups.loan
    /\ answer.total = (IF "asset" \in Covered THEN asset * Rate ELSE 0)
                      - (IF "debt" \in Covered THEN 2 * Rate ELSE 0)
PreviousBase ==
  Priced =>
    /\ (answer.switch = "updating" <=> run = "running")
    /\ (answer.switch = "failed" <=> run = "failed")
    /\ (answer.base = "previous" <=> run # "committed")
ScopeBound ==
  Priced => IF disclose THEN answer.ids = Covered ELSE answer.ids = {}
====
