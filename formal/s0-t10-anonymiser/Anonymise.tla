---- MODULE Anonymise ----
VARIABLES part, valid, target, stage, copy, written, stdout
inputs == <<part, valid, target>>
vars == <<inputs, stage, copy, written, stdout>>
Verbatim == {"header", "kept", "empty"}
Parts == Verbatim \cup {"preamble", "private"}

Init ==
  /\ part \in Parts
  /\ valid \in BOOLEAN
  /\ target \in {"new", "existing", "source"}
  /\ stage = "input"
  /\ copy = "none"
  /\ written = FALSE
  /\ stdout = "silent"

Transform ==
  /\ stage = "input"
  /\ stage' = IF valid THEN "ready" ELSE "done"
  /\ copy' = CASE ~valid -> "none"
                [] part = "private" -> "pseudonym"
                [] part = "preamble" -> "redacted"
                [] OTHER -> "original"
  /\ UNCHANGED <<inputs, written, stdout>>

Write ==
  /\ stage = "ready"
  /\ written' = (target = "new")
  /\ stage' = IF written' THEN "saved" ELSE "done"
  /\ UNCHANGED <<inputs, copy, stdout>>

Report ==
  /\ stage = "saved"
  /\ stdout' = "counts"
  /\ stage' = "done"
  /\ UNCHANGED <<inputs, copy, written>>

Next == Transform \/ Write \/ Report \/ (stage = "done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ part \in Parts /\ valid \in BOOLEAN /\ target \in {"new", "existing", "source"}
  /\ stage \in {"input", "ready", "saved", "done"}
  /\ copy \in {"none", "original", "redacted", "pseudonym"}
  /\ written \in BOOLEAN /\ stdout \in {"silent", "counts"}

PrivateMasked ==
  written => ((part = "private" => copy = "pseudonym") /\ (part = "preamble" => copy = "redacted"))
KeptIntact == written /\ part \in Verbatim => copy = "original"
NewFileOnly == written => valid /\ target = "new"
CountsOnly == stdout = IF written /\ stage = "done" THEN "counts" ELSE "silent"
====
