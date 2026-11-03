--------------------------- MODULE Adoption ---------------------------
EXTENDS Naturals
VARIABLES prepared, grant, source, generated, pins, proof, gates, current,
          preserved, ledger, started
vars == <<prepared, grant, source, generated, pins, proof, gates, current,
          preserved, ledger, started>>
Init == /\ prepared = FALSE /\ grant = FALSE /\ source = FALSE
        /\ generated = FALSE /\ pins = FALSE /\ proof = FALSE
        /\ gates = FALSE /\ current = TRUE /\ preserved = TRUE
        /\ ledger = 17 /\ started = FALSE
Prepare == /\ ~prepared /\ prepared' = TRUE
           /\ UNCHANGED <<grant, source, generated, pins, proof, gates,
                          current, preserved, ledger, started>>
Grant == /\ prepared /\ ~grant /\ grant' = TRUE
         /\ UNCHANGED <<prepared, source, generated, pins, proof, gates,
                        current, preserved, ledger, started>>
CommitSource == /\ prepared /\ ~source /\ source' = TRUE
                /\ UNCHANGED <<prepared, grant, generated, pins, proof, gates,
                               current, preserved, ledger, started>>
Apply == /\ grant /\ source /\ ~generated /\ preserved
         /\ generated' = TRUE
         /\ UNCHANGED <<prepared, grant, source, pins, proof, gates,
                        current, preserved, ledger, started>>
CheckPins == /\ generated /\ ~pins /\ pins' = TRUE
             /\ UNCHANGED <<prepared, grant, source, generated, proof, gates,
                            current, preserved, ledger, started>>
CheckProof == /\ generated /\ ~proof /\ current /\ proof' = TRUE
              /\ UNCHANGED <<prepared, grant, source, generated, pins, gates,
                             current, preserved, ledger, started>>
CheckGates == /\ generated /\ ~gates /\ gates' = TRUE
              /\ UNCHANGED <<prepared, grant, source, generated, pins, proof,
                             current, preserved, ledger, started>>
Drift == /\ ~started /\ current /\ current' = FALSE
         /\ UNCHANGED <<prepared, grant, source, generated, pins, proof, gates,
                        preserved, ledger, started>>
DetectDamage == /\ ~started /\ preserved /\ preserved' = FALSE
                /\ UNCHANGED <<prepared, grant, source, generated, pins, proof,
                               gates, current, ledger, started>>
StartFresh == /\ ~started /\ prepared /\ grant /\ source /\ generated
              /\ pins /\ proof /\ gates /\ current /\ preserved
              /\ started' = TRUE
              /\ UNCHANGED <<prepared, grant, source, generated, pins, proof,
                             gates, current, preserved, ledger>>
Idle == UNCHANGED vars
Next == Prepare \/ Grant \/ CommitSource \/ Apply \/ CheckPins \/ CheckProof
        \/ CheckGates \/ Drift \/ DetectDamage \/ StartFresh \/ Idle
Spec == Init /\ [][Next]_vars
TypeOK == /\ <<prepared, grant, source, generated, pins, proof, gates,
               current, preserved, started>> \in [1..10 -> BOOLEAN]
          /\ ledger \in {0, 17}
Admission == started => (prepared /\ grant /\ source /\ generated /\ pins
                         /\ proof /\ gates /\ current /\ preserved)
HistoryPreserved == ledger = 17
InstallationAuthorized == generated => (grant /\ source)
=============================================================================
