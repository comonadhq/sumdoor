---- MODULE NetWorth ----
EXTENDS Integers

Accounts == {"first", "second"}
Facts == {"enabled", "balance", "rate", "dated"}
States == {"none", "empty", "not_available", "partial", "ready"}
Reasons == {"none", "missing_rate", "no_balance", "history_shallow"}
Modules == {"contract", "service", "outside"}

InsightsAdmits(module) == module \in {"contract", "outside"}

NoAnswer == [state |-> "none", reason |-> "none", counted |-> {}, hasTotal |-> FALSE]

VARIABLES
  holds,
  answer,
  admitted

vars == <<holds, answer, admitted>>

Enabled == {a \in Accounts : "enabled" \in holds[a]}
Lacks(fact) == {a \in Enabled : fact \notin holds[a]}
Priced == Enabled \ (Lacks("balance") \cup Lacks("rate"))

ReasonOf ==
  IF Lacks("rate") # {} THEN "missing_rate"
  ELSE IF Lacks("balance") # {} THEN "no_balance"
  ELSE IF Lacks("dated") # {} THEN "history_shallow"
  ELSE "none"

StateOf ==
  IF Enabled = {} THEN "empty"
  ELSE IF Priced = {} THEN "not_available"
  ELSE IF ReasonOf # "none" THEN "partial"
  ELSE "ready"

Init ==
  /\ holds = [a \in Accounts |-> {}]
  /\ answer = NoAnswer
  /\ admitted = {}

ChangeFact(a, fact) ==
  /\ holds' = [holds EXCEPT ![a] =
       IF fact \in @ THEN @ \ {fact} ELSE @ \cup {fact}]
  /\ answer' = NoAnswer
  /\ UNCHANGED admitted

ReadNetWorth ==
  /\ answer' = [state |-> StateOf,
                reason |-> IF Enabled = {} THEN "none" ELSE ReasonOf,
                counted |-> Priced,
                hasTotal |-> StateOf \in {"partial", "ready"}]
  /\ UNCHANGED <<holds, admitted>>

AdmitImport(module) ==
  /\ InsightsAdmits(module)
  /\ admitted' = admitted \cup {module}
  /\ UNCHANGED <<holds, answer>>

Next ==
  \/ \E a \in Accounts, fact \in Facts : ChangeFact(a, fact)
  \/ ReadNetWorth
  \/ \E module \in Modules : AdmitImport(module)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ holds \in [Accounts -> SUBSET Facts]
  /\ answer \in [state : States, reason : Reasons, counted : SUBSET Accounts, hasTotal : BOOLEAN]
  /\ admitted \subseteq Modules

MissingIsNeverCounted ==
  \A a \in answer.counted : {"enabled", "balance", "rate"} \subseteq holds[a]

NoTotalOfAnEmptySum ==
  answer.hasTotal <=> answer.counted # {}

ReadyHidesNothing ==
  answer.state = "ready" =>
    \A a \in Accounts : "enabled" \in holds[a] => holds[a] = Facts

ReasonStandsWithItsState ==
  answer.reason # "none" <=> answer.state \in {"not_available", "partial"}

InsightsReadsContractsOnly ==
  "service" \notin admitted

====
