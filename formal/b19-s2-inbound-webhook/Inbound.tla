---- MODULE Inbound ----
EXTENDS Naturals, FiniteSets

Attempts == 1..2
Early == {"configuration", "oversize", "signature"}
Invalid == {"malformed", "ambiguous", "missingKey"}
Unroutable == {"retired", "unknown"}
Cases == Early \cup Invalid \cup Unroutable \cup {"failure", "blocked", "allowed", "distinct"}
Reservations == {"current", "retired"}

VARIABLES sample, verified, parsed, routed, rows, documents, result, status
vars == <<sample, verified, parsed, routed, rows, documents, result, status>>
Key(i) == <<"resend", IF sample[i] = "distinct" THEN 2 ELSE 1>>
Slug(i) == IF sample[i] \in Unroutable THEN sample[i] ELSE "current"
Pending(i) == result[i] = "pending"

Init ==
  /\ sample \in [Attempts -> Cases]
  /\ verified = {} /\ parsed = {} /\ routed = {}
  /\ rows = {} /\ documents = {}
  /\ result = [i \in Attempts |-> "pending"]
  /\ status = [i \in Attempts |-> 0]

Reply(i, why, code) ==
  /\ result' = [result EXCEPT ![i] = why]
  /\ status' = [status EXCEPT ![i] = code]

Verify(i) ==
  /\ i \notin verified
  /\ IF sample[i] \in Early
     THEN /\ Reply(i, "stop", IF sample[i] = "configuration" THEN 503 ELSE 200)
          /\ UNCHANGED verified
     ELSE /\ verified' = verified \cup {i}
          /\ UNCHANGED <<result, status>>
  /\ UNCHANGED <<parsed, routed, rows, documents>>

Parse(i) ==
  /\ i \in verified /\ i \notin parsed
  /\ parsed' = parsed \cup {i}
  /\ IF sample[i] \in Invalid
     THEN Reply(i, "stop", IF sample[i] = "missingKey" THEN 503 ELSE 200)
     ELSE UNCHANGED <<result, status>>
  /\ UNCHANGED <<verified, routed, rows, documents>>

Route(i) ==
  /\ i \in parsed /\ i \notin routed
  /\ IF Slug(i) = "current"
     THEN /\ routed' = routed \cup {i}
          /\ UNCHANGED <<result, status>>
     ELSE /\ Reply(i, "stop", 200)
          /\ UNCHANGED routed
  /\ UNCHANGED <<verified, parsed, rows, documents>>

Store(i) ==
  /\ i \in routed
  /\ UNCHANGED <<verified, parsed, routed>>
  /\ IF sample[i] = "failure"
     THEN /\ Reply(i, "stop", 503)
          /\ UNCHANGED <<rows, documents>>
     ELSE IF \E j \in rows : Key(j) = Key(i)
          THEN /\ Reply(i, "repeat", 200)
               /\ UNCHANGED <<rows, documents>>
          ELSE /\ rows' = rows \cup {i}
               /\ Reply(i, IF sample[i] = "blocked" THEN "blocked" ELSE "stored", 200)
               /\ documents' = documents

Next ==
  \/ /\ UNCHANGED sample
     /\ \E i \in Attempts : Pending(i) /\ (Verify(i) \/ Parse(i) \/ Route(i) \/ Store(i))
  \/ /\ \A i \in Attempts : ~Pending(i)
     /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ sample \in [Attempts -> Cases]
  /\ verified \subseteq Attempts /\ parsed \subseteq Attempts /\ routed \subseteq Attempts
  /\ rows \subseteq Attempts /\ documents \subseteq Attempts
  /\ result \in [Attempts -> {"pending", "stop", "stored", "repeat", "blocked"}]
  /\ status \in [Attempts -> {0, 200, 503}]

VerifyFirst ==
  /\ parsed \subseteq verified
  /\ routed \subseteq parsed
  /\ \A i \in verified : sample[i] \notin Early
  /\ \A i \in routed : sample[i] \notin Invalid

CurrentOnly ==
  /\ rows \subseteq routed
  /\ \A i \in routed : Slug(i) \notin {"retired", "unknown"}

StoreOnce ==
  /\ Cardinality(rows) = Cardinality({Key(i) : i \in rows})
  /\ rows = {i \in Attempts : result[i] \in {"stored", "blocked"}}
  /\ \A i \in Attempts : result[i] = "repeat" => \E j \in rows : Key(j) = Key(i)

Response ==
  \A i \in Attempts :
    /\ status[i] = (IF Pending(i) THEN 0
                    ELSE IF sample[i] \in {"configuration", "missingKey", "failure"} THEN 503 ELSE 200)
    /\ ~Pending(i) => ((result[i] = "stop") =
         (sample[i] \in Early \cup Invalid \cup Unroutable \cup {"failure"}))

CallbackOnly ==
  /\ documents = {}
  /\ \A i \in rows : (result[i] = "blocked") = (sample[i] = "blocked")
====
