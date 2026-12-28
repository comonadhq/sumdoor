---- MODULE Callbacks ----
EXTENDS Naturals

Roles == {"service", "user", "anon", "api", "jobs"}
Bodies == 1..6
Sender == <<"resend", "resend", "resend", "resend", "plaid", "saltedge">>
SenderKey == <<2, 2, 3, 1, 2, 2>>
Email == <<1, 2, 1, 1, 1, 1>>
Received == <<1, 1, 1, 2, 0, 0>>
Key(i) == <<Sender[i], SenderKey[i]>>

VARIABLES rows, prior, actor, op, arg, answer, result
vars == <<rows, prior, actor, op, arg, answer, result>>

Init ==
  /\ rows = {} /\ prior = {} /\ result = {}
  /\ actor = "service" /\ op = "init" /\ arg = 0 /\ answer = "none"

Attempt(r, operation, i) ==
  /\ prior' = rows /\ actor' = r /\ op' = operation /\ arg' = i

Store(i) ==
  /\ Attempt("service", "store", i)
  /\ result' = {}
  /\ LET duplicate == \E j \in rows : Key(j) = Key(i)
     IN IF duplicate
        THEN /\ answer' = "repeat" /\ UNCHANGED rows
        ELSE /\ answer' = "stored" /\ rows' = rows \cup {i}

Before(i,j) ==
  \/ Received[i] < Received[j]
  \/ Received[i] = Received[j] /\ SenderKey[i] < SenderKey[j]

Read(e) ==
  /\ Attempt("service", "read", e)
  /\ UNCHANGED rows
  /\ answer' = "read"
  /\ LET matches == {i \in rows : Sender[i] = "resend" /\ Email[i] = e}
     IN result' = {i \in matches : ~(\E j \in matches : Before(j,i))}

Refuse(r, operation) ==
  /\ r # "service" \/ operation \in {"update", "delete"}
  /\ Attempt(r, operation, 0)
  /\ UNCHANGED rows
  /\ result' = {} /\ answer' = "denied"

Discard(why) ==
  /\ Attempt("service", why, 0)
  /\ UNCHANGED rows
  /\ result' = {} /\ answer' = "discarded"

Next ==
  \/ \E i \in Bodies : Store(i)
  \/ \E e \in 1..3 : Read(e)
  \/ \E r \in Roles, operation \in {"store", "read", "update", "delete"} : Refuse(r, operation)
  \/ \E why \in {"invalid", "rollback"} : Discard(why)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ rows \subseteq Bodies /\ prior \subseteq Bodies /\ result \subseteq Bodies
  /\ actor \in Roles /\ arg \in 0..6
  /\ op \in {"init", "store", "read", "update", "delete", "invalid", "rollback"}
  /\ answer \in {"none", "stored", "repeat", "read", "denied", "discarded"}

ServiceOnly ==
  /\ (actor # "service" \/ op \in {"update", "delete"}) =>
       (answer = "denied" /\ rows = prior /\ result = {})
  /\ (op # "read" => result = {})
  /\ (op # "store" => rows = prior)

StoreOnce ==
  /\ \A i,j \in rows : Key(i) = Key(j) => i = j
  /\ (actor = "service" /\ op = "store") =>
       IF \E j \in prior : Sender[j] = Sender[arg] /\ SenderKey[j] = SenderKey[arg]
       THEN answer = "repeat" /\ rows = prior
       ELSE answer = "stored" /\ rows = prior \cup {arg}

ResendOnly ==
  (actor = "service" /\ op = "read") =>
    /\ \A i \in result : i \in prior /\ Sender[i] = "resend" /\ Email[i] = arg
    /\ \A i \in prior : (Sender[i] = "resend" /\ Email[i] = arg) =>
         \E j \in result : Received[j] < Received[i] \/
            (Received[j] = Received[i] /\ SenderKey[j] <= SenderKey[i])
    /\ \A i,j \in result : i = j
====
