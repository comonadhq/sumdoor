---- MODULE Import ----
EXTENDS Naturals, FiniteSets

Batches == {1, 2}
VARIABLES status, eligible, objects, requested, stamped, ranges, posted, events
vars == <<status, eligible, objects, requested, stamped, ranges, posted, events>>

Init ==
  /\ status = [b \in Batches |-> "absent"]
  /\ eligible \in SUBSET Batches
  /\ objects = {}
  /\ requested = {}
  /\ stamped = {}
  /\ ranges = [b \in Batches |-> 0]
  /\ posted = {}
  /\ events = {}

Create(b) ==
  /\ status[b] = "absent" /\ b \in eligible /\ posted = {}
  /\ status' = [status EXCEPT ![b] = "pending"]
  /\ objects' = objects \cup {b}
  /\ UNCHANGED <<eligible, requested, stamped, ranges, posted, events>>

Confirm(b) ==
  /\ status[b] = "pending" /\ posted = {}
  /\ requested' = requested \cup {b}
  /\ UNCHANGED <<status, eligible, objects, stamped, ranges, posted, events>>

Start(b) ==
  /\ status[b] = "pending" /\ b \in requested
  /\ status' = [status EXCEPT ![b] = "running"]
  /\ stamped' = stamped \cup {b}
  /\ UNCHANGED <<eligible, objects, requested, ranges, posted, events>>

ReadRange(b) ==
  /\ status[b] = "running" /\ ranges[b] < 2
  /\ ranges' = [ranges EXCEPT ![b] = @ + 1]
  /\ UNCHANGED <<status, eligible, objects, requested, stamped, posted, events>>

Commit(b) ==
  /\ status[b] = "running" /\ ranges[b] = 2
  /\ posted = {}
  /\ status' = [status EXCEPT ![b] = "completed"]
  /\ posted' = posted \cup {b}
  /\ events' = events \cup {b}
  /\ UNCHANGED <<eligible, objects, requested, stamped, ranges>>

Fail(b) ==
  /\ b \in requested /\ status[b] \in {"pending", "running"}
  /\ status' = [status EXCEPT ![b] = "failed"]
  /\ UNCHANGED <<eligible, objects, requested, stamped, ranges, posted, events>>

Next ==
  \/ \E b \in Batches : Create(b) \/ Confirm(b) \/ Start(b) \/ ReadRange(b) \/ Commit(b) \/ Fail(b)
  \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ status \in [Batches -> {"absent", "pending", "running", "completed", "failed"}]
  /\ ranges \in [Batches -> 0..2]
  /\ {eligible, objects, requested, stamped, posted, events} \subseteq SUBSET Batches

TargetScope ==
  /\ objects = {b \in Batches : status[b] # "absent"}
  /\ requested \subseteq objects /\ objects \subseteq eligible

OrderedReads ==
  /\ stamped \subseteq requested
  /\ \A b \in Batches :
       /\ (status[b] = "running" => b \in stamped)
       /\ (ranges[b] > 0 => b \in stamped)
       /\ (b \in posted => ranges[b] = 2)

AtomicLoad ==
  /\ posted = {b \in Batches : status[b] = "completed"}
  /\ events = posted

AtMostOnce == Cardinality(posted) <= 1
====
