---- MODULE Handshake ----

Callbacks == {"platform", "connector", "other"}
Registered == {"platform", "connector"}
Revisions == {"2025-11-25", "2026-07-28"}
Requested == {"profile.read", "accounts.read", "profile.write"}
Tools == {"get", "options", "accounts", "update"}
Scope(t) == CASE t = "accounts" -> "accounts.read"
              [] t = "update" -> "profile.write"
              [] OTHER -> "profile.read"

VARIABLES stage, registered, callback, decision, grant, verified, token, revision, listed, button

request == <<registered, callback, decision, grant>>
result == <<verified, token, revision, listed, button>>
vars == <<stage, request, result>>

Init ==
  /\ stage = "register" /\ registered = "platform" /\ callback = "platform"
  /\ decision = "deny" /\ grant = {}
  /\ verified = FALSE /\ token = {} /\ revision = "none" /\ listed = {}
  /\ button = "skip"

Register ==
  /\ stage = "register" /\ stage' = "consent"
  /\ registered' \in Registered
  /\ callback' \in Callbacks
  /\ UNCHANGED <<decision, grant, result>>

Consent ==
  /\ stage = "consent"
  /\ decision' \in {"allow", "deny"}
  /\ IF callback = registered /\ decision' = "allow"
     THEN /\ grant' \in (SUBSET Requested) \ {{}}
          /\ stage' = "code"
     ELSE /\ grant' = {}
          /\ stage' = "return"
  /\ UNCHANGED <<registered, callback, result>>

Exchange ==
  /\ stage = "code"
  /\ verified' \in BOOLEAN
  /\ token' = IF verified' THEN grant ELSE {}
  /\ stage' = IF verified' THEN "negotiate" ELSE "return"
  /\ UNCHANGED <<request, revision, listed, button>>

Negotiate ==
  /\ stage = "negotiate" /\ stage' = "list"
  /\ revision' \in Revisions
  /\ UNCHANGED <<request, verified, token, listed, button>>

ListTools ==
  /\ stage = "list" /\ stage' = "return"
  /\ listed' = {t \in Tools : Scope(t) \in token}
  /\ UNCHANGED <<request, verified, token, revision, button>>

Refocus ==
  /\ stage = "return" /\ stage' = "done"
  /\ button' = IF token = {} THEN "skip" ELSE "continue"
  /\ UNCHANGED <<request, verified, token, revision, listed>>

Next == Register \/ Consent \/ Exchange \/ Negotiate \/ ListTools \/ Refocus
        \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stage \in {"register", "consent", "code", "negotiate", "list", "return", "done"}
  /\ registered \in Registered /\ callback \in Callbacks /\ decision \in {"allow", "deny"}
  /\ grant \subseteq Requested /\ verified \in BOOLEAN /\ token \subseteq Requested
  /\ revision \in Revisions \cup {"none"} /\ listed \subseteq Tools
  /\ button \in {"skip", "continue"}

ExactCallback == (callback # registered \/ decision = "deny") =>
  (stage # "code" /\ grant = {} /\ token = {} /\ listed = {})
ConsentBound == token = IF verified THEN grant ELSE {}
Negotiated == (revision \in Revisions) =
  (token # {} /\ stage \in {"list", "return", "done"})
Visible == IF stage \in {"return", "done"}
           THEN \A t \in Tools : (t \in listed) = (Scope(t) \in grant /\ verified)
           ELSE listed = {}
ReturnPath == stage = "done" =>
  ((button = "continue") = (callback = registered /\ decision = "allow" /\ verified))
====
