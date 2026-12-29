---- MODULE Smoke ----
EXTENDS Naturals

VARIABLES changed, registrations, selected, stage, mail, viewer, scoped, basis, exchanged, vault, rows,
          observed, visible, allocation

wiring == <<changed, registrations, selected>>
inputs == <<wiring, mail, viewer, scoped, basis>>
DirectImports == {"scenario", "db", "space", "login"}
Files == DirectImports \cup {"manifest"}
data == <<exchanged, vault, rows>>
evidence == <<observed, visible, allocation>>
vars == <<stage, inputs, data, evidence>>
Mail == {"old", "other", "fresh"}
Users == {"owner", "other"}
Basis == {"accrual", "cash"}
CanRead == viewer = "owner" /\ scoped
Figures == <<4200, 360 + 1825, 2015>>

Init ==
  /\ changed \in Files /\ registrations = 0 /\ selected = "none"
  /\ stage = "loaded" /\ mail \in Mail /\ viewer \in Users
  /\ scoped \in BOOLEAN /\ basis \in Basis
  /\ exchanged = 0 /\ vault = FALSE /\ rows = 0
  /\ observed = FALSE /\ visible = FALSE /\ allocation = <<>>

Register ==
  /\ stage = "loaded" /\ registrations = 0
  /\ registrations' = registrations + 1
  /\ selected' = IF changed = "manifest" THEN "full"
                 ELSE IF changed \in DirectImports THEN "affected" ELSE "none"
  /\ stage' = "request"
  /\ UNCHANGED <<changed, mail, viewer, scoped, basis, data, evidence>>

Login ==
  /\ stage = "request"
  /\ exchanged' = IF mail = "fresh" THEN 1 ELSE 0
  /\ stage' = IF exchanged' = 1 THEN "import" ELSE "clean"
  /\ UNCHANGED <<inputs, vault, rows, evidence>>

Upload ==
  /\ stage = "import"
  /\ vault' = TRUE /\ stage' = "pending"
  /\ UNCHANGED <<inputs, exchanged, rows, evidence>>

Commit ==
  /\ stage = "pending"
  /\ rows' = 3 /\ stage' = "committed"
  /\ UNCHANGED <<inputs, exchanged, vault, evidence>>

Replay ==
  /\ stage = "committed"
  /\ rows' = rows /\ stage' = "replayed"
  /\ UNCHANGED <<inputs, exchanged, vault, evidence>>

Read ==
  /\ stage = "replayed"
  /\ observed' = TRUE /\ visible' = CanRead
  /\ allocation' = IF CanRead THEN Figures ELSE <<>>
  /\ stage' = "clean"
  /\ UNCHANGED <<inputs, data>>

Fail ==
  /\ stage \in {"request", "import", "pending", "committed", "replayed"}
  /\ stage' = "clean"
  /\ UNCHANGED <<inputs, data, evidence>>

ClearVault ==
  /\ stage = "clean"
  /\ vault' = FALSE /\ stage' = "drop"
  /\ UNCHANGED <<inputs, exchanged, rows, evidence>>

DropUser ==
  /\ stage = "drop"
  /\ stage' = "done" /\ rows' = 0
  /\ UNCHANGED <<inputs, exchanged, vault, evidence>>

Next == Register \/ Login \/ Upload \/ Commit \/ Replay \/ Read \/ Fail \/ ClearVault \/ DropUser
        \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ stage \in {"loaded","request","import","pending","committed","replayed","clean","drop","done"}
          /\ exchanged \in 0..1 /\ rows \in Nat /\ vault \in BOOLEAN
          /\ observed \in BOOLEAN /\ visible \in BOOLEAN
Discovery == IF stage = "loaded" THEN registrations = 0
             ELSE /\ registrations = 1
                  /\ selected = IF changed = "manifest" THEN "full" ELSE "affected"
Ownership == /\ (exchanged = 1 => mail = "fresh")
             /\ ((vault \/ rows > 0 \/ observed) => exchanged = 1)
             /\ (visible = (observed /\ CanRead))
             /\ (~visible => allocation = <<>>)
SingleBatch == /\ rows \in {0,3}
               /\ (stage \in {"committed","replayed"} => rows = 3)
               /\ (observed /\ stage # "done" => rows = 3)
Balance == visible => /\ allocation = Figures
                      /\ allocation[1] = allocation[2] + allocation[3]
Cleanup == /\ (stage \in {"drop","done"} => ~vault)
           /\ (stage = "done" => rows = 0)
====
