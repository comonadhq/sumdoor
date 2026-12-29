---- MODULE Broadcast ----
EXTENDS Naturals

VARIABLES layout, request, stage, result, current, previous
vars == <<layout, request, stage, result, current, previous>>

Layouts == [owners : SUBSET {"spine", "inbox"}, body : {"prior", "latest"},
            comment : {"prior", "latest"}, revoked : BOOLEAN]
Requests == [source : {"attachments", "spaces", "probe"},
             mode : {"default", "id", "ids", "extra"},
             space : {"live", "null", "erased"}, hasId : BOOLEAN,
             op : {"INSERT", "UPDATE", "DELETE"}]

Init ==
  /\ layout \in Layouts
  /\ request \in Requests
  /\ request.hasId \/ request.source = "probe"
  /\ stage = "check"
  /\ result = "none" /\ current = {} /\ previous = {}

CheckLayout ==
  /\ stage = "check"
  /\ stage' = IF /\ "spine" \in layout.owners /\ "inbox" \notin layout.owners
                  /\ layout.body = "latest" /\ layout.comment = "latest" /\ layout.revoked
              THEN "validate" ELSE "blocked"
  /\ UNCHANGED <<layout, request, result, current, previous>>

Keys == request.mode = "id" \/ request.source = "attachments"

Validate ==
  /\ stage = "validate"
  /\ result' = CASE request.mode \in {"ids", "extra"} -> "22023"
                 [] OTHER -> IF Keys /\ ~request.hasId THEN "42703"
                             ELSE IF request.space = "live" THEN "ready" ELSE "skipped"
  /\ stage' = IF result' = "ready" THEN "send" ELSE "done"
  /\ UNCHANGED <<layout, request, current, previous>>

Image(key) ==
  LET rowId == IF request.hasId THEN {key} ELSE {}
      row == rowId \cup (IF request.source = "spaces" THEN {"name", "slug"} ELSE {"secret"})
  IN IF Keys THEN rowId ELSE row \ {"slug"}

Send ==
  /\ stage = "send"
  /\ current' = IF request.op = "DELETE" THEN {} ELSE Image("new")
  /\ previous' = IF request.op = "INSERT" THEN {} ELSE Image("old")
  /\ stage' = "done" /\ result' = "sent"
  /\ UNCHANGED <<layout, request>>

Next ==
  \/ CheckLayout \/ Validate \/ Send
  \/ stage \in {"done", "blocked"} /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

SingleSource ==
  stage # "check" =>
    ((stage # "blocked") <=>
      layout = [owners |-> {"spine"}, body |-> "latest", comment |-> "latest", revoked |-> TRUE])

FailClosed ==
  /\ result # "sent" => (current = {} /\ previous = {})
  /\ stage \in {"send", "done"} =>
       IF request.mode \notin {"default", "id"} THEN result = "22023"
       ELSE IF ~request.hasId /\ (request.mode = "id" \/ request.source = "attachments")
            THEN result = "42703"
            ELSE IF request.space # "live" THEN result = "skipped"
                 ELSE result = (IF stage = "send" THEN "ready" ELSE "sent")

KeyOnly ==
  result = "sent" /\ (request.source = "attachments" \/ request.mode = "id") =>
    /\ current = (IF request.op \in {"INSERT", "UPDATE"} THEN {"new"} ELSE {})
    /\ previous = (IF request.op \in {"UPDATE", "DELETE"} THEN {"old"} ELSE {})

SpacePrivacy ==
  /\ "slug" \notin current \cup previous
  /\ result = "sent" /\ request.source = "spaces" /\ request.mode = "default" =>
       "name" \in current \cup previous
====
