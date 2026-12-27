---- MODULE ExportDoors ----
EXTENDS Naturals

States == {"absent", "pending", "running", "completed", "failed"}
Terminal == {"completed", "failed"}
Readers == {"owner", "other"}
Hours == {0, 1, 144, 145, 167, 168}
VARIABLES status, uploaded, terminal, notices, age, reader, ttl

vars == <<status, uploaded, terminal, notices, age, reader, ttl>>

Init ==
  /\ status = "absent"
  /\ uploaded = FALSE
  /\ terminal = "none"
  /\ notices = 0
  /\ age = 0
  /\ reader \in Readers
  /\ ttl = 0

Request ==
  /\ status = "absent"
  /\ status' = "pending"
  /\ UNCHANGED <<uploaded, terminal, notices, age, reader, ttl>>

Start ==
  /\ status \in {"pending", "running"}
  /\ status' = "running"
  /\ UNCHANGED <<uploaded, terminal, notices, age, reader, ttl>>

Upload ==
  /\ status = "running"
  /\ uploaded' = TRUE
  /\ UNCHANGED <<status, terminal, notices, age, reader, ttl>>

Complete ==
  /\ status = "running"
  /\ uploaded
  /\ status' = "completed"
  /\ terminal' = IF terminal = "none" THEN "completed" ELSE terminal
  /\ UNCHANGED <<uploaded, notices, age, reader, ttl>>

Notify ==
  /\ status = "completed"
  /\ notices' = IF notices = 0 THEN notices + 1 ELSE notices
  /\ UNCHANGED <<status, uploaded, terminal, age, reader, ttl>>

Fail ==
  /\ status \in {"pending", "running"}
  /\ status' = "failed"
  /\ terminal' = IF terminal = "none" THEN "failed" ELSE terminal
  /\ UNCHANGED <<uploaded, notices, age, reader, ttl>>

Advance ==
  /\ status # "absent"
  /\ age' \in Hours
  /\ age' > age
  /\ ttl' = IF ttl + age > age' THEN ttl + age - age' ELSE 0
  /\ UNCHANGED <<status, uploaded, terminal, notices, reader>>

Read ==
  /\ reader' \in Readers
  /\ ttl' = IF reader' = "owner" /\ status = "completed" /\ age < 168
            THEN IF age <= 144 THEN 24 ELSE 168 - age
            ELSE 0
  /\ UNCHANGED <<status, uploaded, terminal, notices, age>>

Next == Request \/ Start \/ Upload \/ Complete \/ Notify \/ Fail \/ Advance \/ Read
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ status \in States
  /\ terminal \in Terminal \cup {"none"}
  /\ uploaded \in BOOLEAN
  /\ notices \in Nat
  /\ age \in Hours
  /\ reader \in Readers
  /\ ttl \in Nat

PrivateLink == ttl > 0 => reader = "owner" /\ status = "completed" /\ uploaded
BoundedLink == ttl <= 24 /\ age + ttl <= 168
OneNotice == notices <= 1 /\ (notices = 1 => status = "completed")
TerminalState ==
  /\ (terminal # "none" => status = terminal)
  /\ (status = "completed" => uploaded)
====
