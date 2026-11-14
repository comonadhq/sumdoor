------------------------------ MODULE ReviewLoop ------------------------------
EXTENDS Naturals
Kinds == {"product", "docs"}
Classes == {"gate", "record", "machine", "other"}
Steps == {"start", "iteration1", "iteration2", "review", "fixed", "rechecked"}
NeedsProof(c) == c \cap {"gate", "record"} # {}
Done(k) == IF k = "product" THEN {"iteration2", "rechecked"} ELSE {"review", "rechecked"}
VARIABLES kind, changes, step, critical, important, recurs, ticket, ci, proof, merged
vars == <<kind, changes, step, critical, important, recurs, ticket, ci, proof, merged>>
Init == /\ kind \in Kinds
        /\ changes \in (SUBSET Classes) \ {{}}
        /\ kind = "docs" => changes \subseteq {"record", "other"}
        /\ step = "start"
        /\ critical = FALSE /\ important = FALSE
        /\ recurs = FALSE /\ ticket = FALSE
        /\ ci = FALSE /\ proof = FALSE /\ merged = FALSE
AddRecord == /\ ~merged /\ step = "start"
             /\ "machine" \in changes /\ "record" \notin changes
             /\ changes' = changes \cup {"record"}
             /\ ci' = FALSE /\ proof' = FALSE
             /\ UNCHANGED <<kind, step, critical, important, recurs, ticket, merged>>
Iterate == /\ ~merged /\ kind = "product" /\ step \in {"start", "iteration1"}
           /\ step' = IF step = "start" THEN "iteration1" ELSE "iteration2"
           /\ critical' \in BOOLEAN /\ important' \in BOOLEAN
           /\ ci' = FALSE /\ proof' = FALSE
           /\ UNCHANGED <<kind, changes, recurs, ticket, merged>>
Review == /\ ~merged /\ kind = "docs" /\ step = "start"
          /\ step' = "review"
          /\ critical' \in BOOLEAN /\ important' \in BOOLEAN
          /\ UNCHANGED <<kind, changes, recurs, ticket, ci, proof, merged>>
Fix == /\ ~merged /\ step \in {"iteration2", "review", "rechecked"} /\ important
       /\ step' = "fixed"
       /\ ci' = FALSE /\ proof' = FALSE
       /\ UNCHANGED <<kind, changes, critical, important, recurs, ticket, merged>>
Recheck == /\ ~merged /\ step = "fixed"
           /\ step' = "rechecked"
           /\ \/ important' = FALSE /\ recurs' \in {recurs, TRUE}
              \/ important' = TRUE /\ recurs' = recurs
           /\ critical' \in {critical, TRUE}
           /\ UNCHANGED <<kind, changes, ticket, ci, proof, merged>>
File == /\ recurs /\ ~ticket
        /\ ticket' = TRUE
        /\ UNCHANGED <<kind, changes, step, critical, important, recurs, ci, proof, merged>>
RunCI == /\ ~merged /\ ~ci
         /\ ci' = TRUE
         /\ proof' = NeedsProof(changes)
         /\ UNCHANGED <<kind, changes, step, critical, important, recurs, ticket, merged>>
Merge == /\ ~merged /\ ci
         /\ step \in Done(kind)
         /\ ~critical /\ ~important
         /\ recurs => ticket
         /\ "machine" \in changes => "record" \in changes
         /\ merged' = TRUE
         /\ UNCHANGED <<kind, changes, step, critical, important, recurs, ticket, ci, proof>>
Next == \/ AddRecord \/ Iterate \/ Review \/ Fix \/ Recheck \/ File \/ RunCI \/ Merge
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TypeOK == /\ kind \in Kinds /\ changes \subseteq Classes /\ step \in Steps
          /\ critical \in BOOLEAN /\ important \in BOOLEAN /\ recurs \in BOOLEAN
          /\ ticket \in BOOLEAN /\ ci \in BOOLEAN /\ proof \in BOOLEAN /\ merged \in BOOLEAN
ProofHeld == merged => (changes \cap {"gate", "machine"} # {} => proof)
OtherNone == (merged /\ changes \cap {"gate", "record", "machine"} = {}) => ~proof
CriticalBlocks == merged => ~critical
ImportantResolved == merged => ~important
ProductPath == (merged /\ kind = "product") => step \in {"iteration2", "rechecked"}
DocsPath == kind = "docs" => step \notin {"iteration1", "iteration2"}
RecurringTicketed == merged => (recurs => ticket)
=============================================================================
