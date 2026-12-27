---- MODULE PinnedDay ----
EXTENDS Naturals

MaxCalls == 3

VARIABLES production, pin, calls, source, reports

vars == <<production, pin, calls, source, reports>>

TypeOK ==
  /\ production \in BOOLEAN
  /\ pin \in {"unset", "valid", "malformed"}
  /\ calls \in 0..MaxCalls
  /\ source \in {"none", "pin", "clock", "refused"}
  /\ reports \in 0..MaxCalls

Init ==
  /\ production \in BOOLEAN
  /\ pin \in {"unset", "valid", "malformed"}
  /\ calls = 0
  /\ source = "none"
  /\ reports = 0

AnswerPinned ==
  /\ calls < MaxCalls
  /\ ~production
  /\ pin = "valid"
  /\ source' = "pin"
  /\ calls' = calls + 1
  /\ UNCHANGED <<production, pin, reports>>

RefuseMalformedPin ==
  /\ calls < MaxCalls
  /\ ~production
  /\ pin = "malformed"
  /\ source' = "refused"
  /\ calls' = calls + 1
  /\ UNCHANGED <<production, pin, reports>>

IgnorePin ==
  /\ calls < MaxCalls
  /\ production
  /\ pin # "unset"
  /\ source' = "clock"
  /\ reports' = IF reports = 0 THEN 1 ELSE reports
  /\ calls' = calls + 1
  /\ UNCHANGED <<production, pin>>

AnswerFromClock ==
  /\ calls < MaxCalls
  /\ pin = "unset"
  /\ source' = "clock"
  /\ calls' = calls + 1
  /\ UNCHANGED <<production, pin, reports>>

Finished ==
  /\ calls = MaxCalls
  /\ UNCHANGED vars

Next ==
  \/ AnswerPinned
  \/ RefuseMalformedPin
  \/ IgnorePin
  \/ AnswerFromClock
  \/ Finished

Spec == Init /\ [][Next]_vars

ProductionReadsClock ==
  production => source \in {"none", "clock"}

MalformedPinNeverAnswers ==
  (~production /\ pin = "malformed") => source \in {"none", "refused"}

IgnoredPinReportedOnce ==
  reports = IF production /\ pin # "unset" /\ calls > 0 THEN 1 ELSE 0

====
