---- MODULE Retention ----
EXTENDS Naturals

VARIABLES authority, original, due, state, files, deleting, read, swept, audit
facts == <<authority, original, due>>
vars == <<facts, state, files, deleting, read, swept, audit>>
States == {"pending", "processing", "suggested", "matched", "archived", "no_match"}
Rights == {"owner", "paths", "confirmed", "write", "read"}
CanDelete == {"owner", "paths", "confirmed", "write"} \subseteq authority
CanRead == {"owner", "paths", "read"} \subseteq authority
Objects == {"original", "preview"}

Init ==
  /\ authority \in SUBSET Rights
  /\ original \in States /\ due \in BOOLEAN
  /\ state = original /\ files = Objects
  /\ deleting = FALSE /\ read = FALSE /\ swept = FALSE /\ audit = FALSE

Download ==
  /\ state # "deleted" /\ "original" \in files /\ CanRead
  /\ read' = TRUE
  /\ UNCHANGED <<facts, state, files, deleting, swept, audit>>

BeginDelete ==
  /\ CanDelete /\ ~deleting
  /\ state \notin {"deleted", "matched"}
  /\ deleting' = TRUE
  /\ UNCHANGED <<facts, state, files, read, swept, audit>>

Remove ==
  /\ deleting /\ files # {}
  /\ files' = files \ {IF "preview" \in files THEN "preview" ELSE "original"}
  /\ UNCHANGED <<facts, state, deleting, read, swept, audit>>

Interrupt ==
  /\ deleting /\ deleting' = FALSE
  /\ UNCHANGED <<facts, state, files, read, swept, audit>>

Commit ==
  /\ deleting
  /\ files = {}
  /\ state' = "deleted" /\ deleting' = FALSE /\ audit' = TRUE
  /\ UNCHANGED <<facts, files, read, swept>>

Sweep ==
  /\ ~deleting /\ due /\ state = "pending"
  /\ state' = "no_match" /\ swept' = TRUE
  /\ UNCHANGED <<facts, files, deleting, read, audit>>

Next == Download \/ BeginDelete \/ Remove \/ Interrupt \/ Commit \/ Sweep \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TypeOK == state \in States \cup {"deleted"} /\ files \subseteq Objects
          /\ deleting \in BOOLEAN /\ read \in BOOLEAN /\ swept \in BOOLEAN /\ audit \in BOOLEAN
ScopedRead == read => CanRead
Confirmed == (deleting \/ files # Objects \/ audit) => CanDelete
PreserveLink == original = "matched" => (state = original /\ files = Objects)
FilesFirst == state = "deleted" => files = {}
AuditOnce == audit = (state = "deleted")
OnlyPending == (swept => (original = "pending" /\ due))
               /\ (state # "deleted" => state = IF swept THEN "no_match" ELSE original)
====
