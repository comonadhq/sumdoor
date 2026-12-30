---- MODULE KeyTools ----
EXTENDS Naturals

VARIABLES status, preset, scopes, disabled, peer, emails, reply, previous,
          caller, request, audited, listed, callable

Tools == {"read", "write"}
Presets == {"read", "all"}
Clients == {"owner", "aal1", "otherUser", "otherSpace", "key", "oauth"}
Requests == {"empty", "read", "twice", "write", "both", "unknown"}
Grants(p) == IF p = "all" THEN Tools ELSE {"read"}
Selection(r) == CASE r = "empty" -> {}
                  [] r \in {"read", "twice"} -> {"read"}
                  [] r = "write" -> {"write"}
                  [] OTHER -> Tools
key == <<status, preset, scopes, disabled>>
edit == <<previous, caller, request, audited>>
view == <<listed, callable>>
vars == <<key, peer, emails, reply, edit, view>>

Init ==
  /\ status = "new" /\ preset \in Presets
  /\ scopes = {} /\ disabled = {} /\ peer = {} /\ emails = 0
  /\ reply = "none" /\ previous = {} /\ caller = "owner"
  /\ request = "none" /\ audited = FALSE /\ listed = {} /\ callable = {}

Create ==
  /\ status = "new"
  /\ status' = "active" /\ scopes' = Grants(preset)
  /\ disabled' \in SUBSET Tools
  /\ emails' = emails + 1 /\ reply' = "secret"
  /\ UNCHANGED <<preset, peer, edit, view>>

Edit ==
  /\ status # "new" /\ caller' \in Clients /\ request' \in Requests
  /\ previous' = disabled
  /\ LET accept == caller' = "owner" /\ status = "active" /\ request' # "unknown"
     IN /\ reply' = IF accept THEN "summary" ELSE "denied"
        /\ disabled' = IF accept THEN Selection(request') ELSE disabled
        /\ audited' = (accept /\ disabled' # disabled)
  /\ UNCHANGED <<status, preset, scopes, emails, peer, view>>

Deactivate ==
  /\ status = "active" /\ status' \in {"revoked", "expired"}
  /\ reply' = "inactive"
  /\ UNCHANGED <<preset, scopes, disabled, peer, emails, edit, view>>

Read ==
  /\ status # "new"
  /\ LET current == IF status = "active" THEN scopes \ disabled ELSE {}
     IN /\ listed' = current
        /\ callable' = current
        /\ peer' = current
  /\ reply' = "read"
  /\ UNCHANGED <<key, emails, edit>>

Next == Create \/ Edit \/ Deactivate \/ Read
Spec == Init /\ [][Next]_vars

TypeOK == /\ status \in {"new", "active", "expired", "revoked"}
          /\ preset \in Presets /\ scopes \subseteq Tools
          /\ disabled \subseteq Tools /\ peer \subseteq Tools
          /\ emails \in 0..1 /\ caller \in Clients /\ request \in Requests \cup {"none"}
          /\ previous \subseteq Tools /\ audited \in BOOLEAN
          /\ reply \in {"none", "secret", "summary", "denied", "inactive", "read"}
          /\ listed \subseteq Tools /\ callable \subseteq Tools
Owned == reply \in {"summary", "denied"} =>
          /\ (reply = "summary") = (caller = "owner" /\ status = "active" /\ request # "unknown")
          /\ disabled = IF reply = "summary" THEN Selection(request) ELSE previous
          /\ audited = (disabled # previous)
Preserved == status # "new" => scopes = Grants(preset)
Visible == reply = "read" =>
           /\ listed = callable
           /\ listed = IF status = "active" THEN Grants(preset) \ disabled ELSE {}
Notice == /\ emails = IF status = "new" THEN 0 ELSE 1
          /\ reply = "secret" => status = "active" /\ emails = 1 /\ request = "none"
====
