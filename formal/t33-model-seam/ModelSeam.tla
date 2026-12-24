---- MODULE ModelSeam ----

VARIABLES configured, seamOptions, reply, sent, outcome

vars == <<configured, seamOptions, reply, sent, outcome>>

TypeOK ==
  /\ configured \in BOOLEAN
  /\ seamOptions \in BOOLEAN
  /\ reply \in {"valid", "off_schema", "error"}
  /\ sent \in BOOLEAN
  /\ outcome \in {"pending", "gate_refused", "answer", "invalid_answer", "unavailable"}

Init ==
  /\ configured \in BOOLEAN
  /\ seamOptions \in BOOLEAN
  /\ reply \in {"valid", "off_schema", "error"}
  /\ sent = FALSE
  /\ outcome = "pending"

RefuseCallSite ==
  /\ outcome = "pending"
  /\ ~seamOptions
  /\ outcome' = "gate_refused"
  /\ UNCHANGED <<configured, seamOptions, reply, sent>>

RefuseUnconfigured ==
  /\ outcome = "pending"
  /\ seamOptions
  /\ ~configured
  /\ outcome' = "unavailable"
  /\ UNCHANGED <<configured, seamOptions, reply, sent>>

Send ==
  /\ outcome = "pending"
  /\ ~sent
  /\ seamOptions
  /\ configured
  /\ sent' = TRUE
  /\ UNCHANGED <<configured, seamOptions, reply, outcome>>

GiveAnswer ==
  /\ outcome = "pending"
  /\ sent
  /\ reply = "valid"
  /\ outcome' = "answer"
  /\ UNCHANGED <<configured, seamOptions, reply, sent>>

RefuseAnswer ==
  /\ outcome = "pending"
  /\ sent
  /\ reply = "off_schema"
  /\ outcome' = "invalid_answer"
  /\ UNCHANGED <<configured, seamOptions, reply, sent>>

RefuseError ==
  /\ outcome = "pending"
  /\ sent
  /\ reply = "error"
  /\ outcome' = "unavailable"
  /\ UNCHANGED <<configured, seamOptions, reply, sent>>

Finished ==
  /\ outcome # "pending"
  /\ UNCHANGED vars

Next ==
  \/ RefuseCallSite
  \/ RefuseUnconfigured
  \/ Send
  \/ GiveAnswer
  \/ RefuseAnswer
  \/ RefuseError
  \/ Finished

Spec == Init /\ [][Next]_vars

SentWithZeroRetention == sent => seamOptions

UnconfiguredSendsNothing == ~configured => ~sent

AnswerMeetsSchema == outcome = "answer" => (sent /\ reply = "valid")

====
