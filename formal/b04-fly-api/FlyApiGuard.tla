---- MODULE FlyApiGuard ----
EXTENDS Naturals

MaxCalls == 2
Addresses == {"none", "ip_a", "ip_b"}
Statuses == {"idle", "admitted", "rate_limited_429", "ready_200", "ready_503"}

VARIABLES counts, lastAddr, lastStatus, bearerResolved, dbUp, leakedSensitive

vars == <<counts, lastAddr, lastStatus, bearerResolved, dbUp, leakedSensitive>>

TypeOK ==
  /\ counts \in [Addresses -> 0..(MaxCalls + 1)]
  /\ lastAddr \in Addresses
  /\ lastStatus \in Statuses
  /\ bearerResolved \in BOOLEAN
  /\ dbUp \in BOOLEAN
  /\ leakedSensitive \in BOOLEAN

Init ==
  /\ counts = [a \in Addresses |-> 0]
  /\ lastAddr = "none"
  /\ lastStatus = "idle"
  /\ bearerResolved = FALSE
  /\ dbUp = FALSE
  /\ leakedSensitive = FALSE

CallWithoutFlyIp ==
  /\ lastAddr' = "none"
  /\ lastStatus' = "admitted"
  /\ bearerResolved' = TRUE
  /\ leakedSensitive' = FALSE
  /\ UNCHANGED <<counts, dbUp>>

CallWithinLimit(a) ==
  /\ a \in {"ip_a", "ip_b"}
  /\ counts[a] < MaxCalls
  /\ counts' = [counts EXCEPT ![a] = @ + 1]
  /\ lastAddr' = a
  /\ lastStatus' = "admitted"
  /\ bearerResolved' = TRUE
  /\ leakedSensitive' = FALSE
  /\ UNCHANGED dbUp

CallOverLimit(a) ==
  /\ a \in {"ip_a", "ip_b"}
  /\ counts[a] >= MaxCalls
  /\ lastAddr' = a
  /\ lastStatus' = "rate_limited_429"
  /\ bearerResolved' = FALSE
  /\ leakedSensitive' = FALSE
  /\ UNCHANGED <<counts, dbUp>>

AdvanceWindow ==
  /\ counts' = [a \in Addresses |-> 0]
  /\ lastStatus' = "idle"
  /\ bearerResolved' = FALSE
  /\ UNCHANGED <<lastAddr, dbUp, leakedSensitive>>

ProbeReady(up) ==
  /\ up \in BOOLEAN
  /\ dbUp' = up
  /\ lastStatus' = IF up THEN "ready_200" ELSE "ready_503"
  /\ bearerResolved' = FALSE
  /\ leakedSensitive' = FALSE
  /\ UNCHANGED <<counts, lastAddr>>

Next ==
  \/ CallWithoutFlyIp
  \/ \E a \in {"ip_a", "ip_b"} : CallWithinLimit(a)
  \/ \E a \in {"ip_a", "ip_b"} : CallOverLimit(a)
  \/ AdvanceWindow
  \/ \E up \in BOOLEAN : ProbeReady(up)

Spec == Init /\ [][Next]_vars

MissingFlyIpUncounted ==
  counts["none"] = 0

OverLimitNeverResolvesBearer ==
  lastStatus = "rate_limited_429" => ~bearerResolved

DbDownNeverReady ==
  ~dbUp => lastStatus /= "ready_200"

NoSensitiveLeak ==
  ~leakedSensitive

====
