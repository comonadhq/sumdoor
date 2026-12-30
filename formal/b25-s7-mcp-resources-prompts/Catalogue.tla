---- MODULE Catalogue ----
EXTENDS Naturals

VARIABLES stage, caller, installed, granted, disabled, listed, request, target, ran, released

Spaces == {"one", "two"}
Reads == {"first", "second"}
Tools == Reads \cup {"write"}
Surfaces == {"resource", "prompt", "unsafe"}
Requests == {{"resource"}, {"prompt"}, {"unsafe"}, {"resource", "prompt"}}
Needs(surface) == CASE surface = "resource" -> {"first"}
                    [] surface = "prompt" -> Reads
                    [] OTHER -> {"write"}
Required(batch) == UNION {Needs(surface) : surface \in batch}
Allowed == ((installed \cap granted) \cap Reads) \ disabled
context == <<caller, installed, granted, disabled>>
result == <<request, target, ran, released>>
vars == <<stage, context, listed, result>>

Init ==
  /\ stage = "new" /\ caller = "one"
  /\ installed = {} /\ granted = {} /\ disabled = {}
  /\ listed = {} /\ request = {} /\ target = "invalid" /\ ran = {} /\ released = {}

Discover ==
  /\ stage = "new"
  /\ caller' \in Spaces
  /\ installed' \in {set \cup {"write"} : set \in SUBSET Reads}
  /\ granted' \in {set \cup {"write"} : set \in SUBSET Reads}
  /\ disabled' \in SUBSET Reads
  /\ LET visible == ((installed' \cap granted') \cap Reads) \ disabled'
     IN listed' = {s \in Surfaces : Needs(s) \subseteq visible}
  /\ stage' = "ready"
  /\ UNCHANGED result

Dispatch ==
  /\ stage = "ready"
  /\ request' \in Requests
  /\ target' \in Spaces \cup {"invalid"}
  /\ LET permitted == Required(request') \subseteq Allowed
     IN ran' = IF permitted /\ target' \in Spaces THEN Required(request') ELSE {}
  /\ released' = IF ran' # {} /\ target' = caller THEN {target'} ELSE {}
  /\ stage' = "done"
  /\ UNCHANGED <<context, listed>>

Finish ==
  /\ stage = "done"
  /\ stage' = "new"
  /\ listed' = {} /\ request' = {} /\ target' = "invalid" /\ ran' = {} /\ released' = {}
  /\ UNCHANGED context

Next == Discover \/ Dispatch \/ Finish
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stage \in {"new", "ready", "done"} /\ caller \in Spaces
  /\ installed \subseteq Tools /\ granted \subseteq Tools /\ disabled \subseteq Reads
  /\ listed \subseteq Surfaces /\ request \in Requests \cup {{}}
  /\ target \in Spaces \cup {"invalid"} /\ ran \subseteq Tools /\ released \subseteq Spaces

Visible == stage # "new" =>
  \A s \in Surfaces : (s \in listed) =
    (\A r \in Needs(s) : r \in installed /\ r \in granted /\ r \notin disabled /\ r \in Reads)
Guarded == stage = "done" =>
  ran = IF request \subseteq listed /\ target # "invalid" THEN Required(request) ELSE {}
ReadOnly == ran \subseteq Reads
Isolated == released = IF ran # {} /\ caller = target THEN {caller} ELSE {}
====
