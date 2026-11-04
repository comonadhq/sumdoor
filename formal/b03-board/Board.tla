------------------------------ MODULE Board ------------------------------
EXTENDS Naturals, FiniteSets
Families == {"aliases", "completions", "origins", "writers", "categories"}
VARIABLES board, studio, controls, history, runs, iteration, status, dirty
vars == <<board, studio, controls, history, runs, iteration, status, dirty>>
Init == /\ board \in BOOLEAN
        /\ studio \in BOOLEAN
        /\ controls \in SUBSET Families
        /\ history \in BOOLEAN
        /\ runs = 0 /\ iteration = 0 /\ status = "waiting" /\ dirty = FALSE
Start == /\ status = "waiting" /\ runs = 0
         /\ board /\ studio
         /\ controls = Families /\ history
         /\ runs' = 1 /\ status' = "running"
         /\ UNCHANGED <<board, studio, controls, history, iteration, dirty>>
Review == /\ status = "running" /\ iteration < 2
          /\ iteration' = iteration + 1 /\ dirty' = FALSE
          /\ UNCHANGED <<board, studio, controls, history, runs, status>>
Repair == /\ status = "running" /\ dirty' = TRUE
          /\ UNCHANGED <<board, studio, controls, history, runs, iteration, status>>
Finish == /\ status = "running" /\ iteration = 2 /\ ~dirty
          /\ status' = "clean"
          /\ UNCHANGED <<board, studio, controls, history, runs, iteration, dirty>>
Recur == /\ status = "running"
         /\ status' = "unclean"
         /\ UNCHANGED <<board, studio, controls, history, runs, iteration, dirty>>
Wait == UNCHANGED vars
Next == Start \/ Review \/ Repair \/ Finish \/ Recur \/ Wait
Spec == Init /\ [][Next]_vars
TypeOK == /\ board \in BOOLEAN /\ studio \in BOOLEAN /\ history \in BOOLEAN
          /\ dirty \in BOOLEAN /\ controls \subseteq Families /\ runs \in 0..1 /\ iteration \in 0..2
          /\ status \in {"waiting", "running", "clean", "unclean"}
Prerequisites == runs = 1 => (board /\ studio)
Evidence == runs = 1 => controls = Families
History == runs = 1 => history
Bounded == /\ runs <= 1 /\ iteration <= 2
Clean == status = "clean" => (runs = 1 /\ iteration = 2 /\ ~dirty)
=============================================================================
