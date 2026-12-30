---- MODULE Dcr ----
EXTENDS Naturals, FiniteSets

VARIABLES counts, ip, admitted, kind, metadata, revoker, stage, age, redirect, grant, tokens, sameUri, lastUse

IPs == {1, 2, 3}
Capacity == 2
Tracked == {i \in IPs : counts[i] > 0}
Empty == [i \in IPs |-> 0]
window == <<counts, ip, admitted>>
client == <<kind, metadata, revoker>>
evidence == <<grant, tokens, sameUri, lastUse>>
vars == <<window, client, stage, age, redirect, evidence>>
Active == kind = "static" \/ age < 1
Matches == redirect \in {"exact", "port"}

Init ==
  /\ counts = Empty /\ ip = 0 /\ admitted = FALSE
  /\ kind \in {"dcr", "static"} /\ metadata = "none" /\ revoker = "none"
  /\ stage = IF kind = "static" THEN "registered" ELSE "calls"
  /\ age = 0 /\ redirect = "none"
  /\ grant = FALSE /\ tokens = 0 /\ sameUri = FALSE /\ lastUse = 0

Call ==
  /\ stage = "calls"
  /\ ip' \in IPs /\ counts[ip'] < 11
  /\ IF ip' \notin Tracked /\ Cardinality(Tracked) = Capacity
     THEN /\ UNCHANGED counts
          /\ admitted' = FALSE
     ELSE /\ counts' = [counts EXCEPT ![ip'] = @ + 1]
          /\ admitted' = (counts[ip'] < 10)
  /\ UNCHANGED <<client, stage, age, redirect, evidence>>

Reset ==
  /\ stage = "calls"
  /\ counts' = Empty /\ ip' = 0 /\ admitted' = FALSE
  /\ UNCHANGED <<client, stage, age, redirect, evidence>>

Register ==
  /\ stage = "calls" /\ ip # 0
  /\ metadata' \in {"public", "malformed", "mixed"}
  /\ stage' = IF admitted /\ metadata' = "public" THEN "registered" ELSE "refused"
  /\ UNCHANGED <<window, kind, revoker, age, redirect, evidence>>

Tick ==
  /\ stage \in {"registered", "preview", "code", "token", "rotated"}
  /\ age < 2 /\ age' = age + 1
  /\ UNCHANGED <<window, client, stage, redirect, evidence>>

Preview ==
  /\ stage = "registered"
  /\ redirect' \in {"exact", "port", "other"}
  /\ stage' = IF Active /\ Matches' THEN "preview" ELSE "refused"
  /\ lastUse' = IF stage' = "preview" THEN age ELSE lastUse
  /\ UNCHANGED <<client, window, age, grant, tokens, sameUri>>

Consent ==
  /\ stage \in {"registered", "preview"}
  /\ redirect' \in {"exact", "port", "other"}
  /\ grant' = (Active /\ Matches')
  /\ stage' = IF grant' THEN "code" ELSE "refused"
  /\ lastUse' = IF grant' THEN age ELSE lastUse
  /\ UNCHANGED <<client, window, age, tokens, sameUri>>

Exchange ==
  /\ stage = "code"
  /\ sameUri' \in BOOLEAN
  /\ tokens' = IF Active /\ sameUri' THEN 1 ELSE 0
  /\ stage' = IF tokens' = 1 THEN "token" ELSE "refused"
  /\ lastUse' = IF tokens' = 1 THEN age ELSE lastUse
  /\ UNCHANGED <<client, window, age, redirect, grant>>

Refresh ==
  /\ stage = "token"
  /\ tokens' = IF Active THEN tokens + 1 ELSE tokens
  /\ stage' = IF Active THEN "rotated" ELSE "refused"
  /\ lastUse' = IF tokens' > tokens THEN age ELSE lastUse
  /\ UNCHANGED <<client, window, age, redirect, grant, sameUri>>

Revoke ==
  /\ stage \in {"token", "rotated"}
  /\ revoker' \in {"matching", "foreign", "holder"}
  /\ stage' = IF revoker' = "foreign" THEN "refused" ELSE "revoked"
  /\ UNCHANGED <<kind, metadata, window, age, redirect, evidence>>

Next == Call \/ Reset \/ Register \/ Tick \/ Preview \/ Consent \/ Exchange \/ Refresh \/ Revoke
        \/ (stage \in {"refused", "revoked"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ counts \in [IPs -> 0..11] /\ ip \in IPs \cup {0} /\ admitted \in BOOLEAN
          /\ stage \in {"calls","registered","preview","code","token","rotated","refused","revoked"}
          /\ kind \in {"dcr","static"} /\ metadata \in {"none","public","malformed","mixed"}
          /\ revoker \in {"none","matching","foreign","holder"}
          /\ redirect \in {"none","exact","port","other"}
          /\ grant \in BOOLEAN /\ sameUri \in BOOLEAN /\ tokens \in 0..2 /\ age \in 0..2 /\ lastUse \in 0..age
Rate == /\ Cardinality(Tracked) <= Capacity
        /\ IF ip = 0 THEN counts = Empty /\ ~admitted
           ELSE /\ admitted = (counts[ip] \in 1..10)
                /\ (ip \notin Tracked => Cardinality(Tracked) = Capacity)
Atomic == (kind = "dcr" /\ (stage \notin {"calls", "refused"} \/ grant))
          => (admitted /\ metadata = "public")
BoundRedirect == /\ (stage = "preview" \/ grant) => Matches
                 /\ (tokens > 0 => grant /\ sameUri)
Lifetime == /\ kind = "static" \/ lastUse = 0
            /\ (stage = "revoked") = (revoker \in {"matching", "holder"})
====
