---- MODULE Extraction ----
EXTENDS Naturals

Kinds == {"receipt", "invoice", "statement", "other"}
Extractable == {"receipt", "invoice"}
VARIABLES owned, pdf, exponent, step, kind, reads, retries, amount, status, original
vars == <<owned, pdf, exponent, step, kind, reads, retries, amount, status, original>>

Init ==
  /\ owned \in BOOLEAN /\ pdf \in BOOLEAN /\ exponent \in BOOLEAN
  /\ step = "start" /\ kind = "unknown"
  /\ reads = 0 /\ retries = 0 /\ amount = FALSE
  /\ status = "processing" /\ original = TRUE

Read ==
  /\ step = "start"
  /\ owned
  /\ reads' = 1 /\ step' = "classify"
  /\ UNCHANGED <<owned, pdf, exponent, kind, retries, amount, status, original>>

Classify(k) ==
  /\ step = "classify"
  /\ kind' = k
  /\ step' = IF k \in Extractable THEN "extract" ELSE "done"
  /\ status' = IF k \in Extractable THEN status ELSE "archived"
  /\ UNCHANGED <<owned, pdf, exponent, reads, retries, amount, original>>

Fallback ==
  /\ step \in {"classify", "extract"}
  /\ pdf /\ retries = 0
  /\ retries' = retries + 1
  /\ UNCHANGED <<owned, pdf, exponent, step, kind, reads, amount, status, original>>

Extract ==
  /\ step = "extract"
  /\ step' = "done"
  /\ amount' \in (IF exponent THEN BOOLEAN ELSE {FALSE})
  /\ UNCHANGED <<owned, pdf, exponent, kind, reads, retries, status, original>>

Refuse ==
  /\ step \in {"start", "classify", "extract"}
  /\ step' = "failed"
  /\ UNCHANGED <<owned, pdf, exponent, kind, reads, retries, amount, status, original>>

Next ==
  \/ Read \/ (\E k \in Kinds : Classify(k)) \/ Fallback \/ Extract \/ Refuse
  \/ (step \in {"done", "failed"} /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ owned \in BOOLEAN /\ pdf \in BOOLEAN /\ exponent \in BOOLEAN
  /\ step \in {"start", "classify", "extract", "failed", "done"}
  /\ kind \in Kinds \cup {"unknown"}
  /\ reads \in 0..1 /\ retries \in Nat /\ amount \in BOOLEAN
  /\ status \in {"processing", "archived"} /\ original \in BOOLEAN

OwnSpace == reads = 1 => owned
StopEarly ==
  /\ (step = "extract" => kind \in Extractable)
  /\ (kind \in {"statement", "other"} => (step = "done" /\ status = "archived" /\ ~amount))
OneFallback == retries <= 1 /\ (retries = 1 => pdf)
KeepOriginal == original /\ (step = "failed" => (status = "processing" /\ ~amount))
KnownScale == amount => (exponent /\ kind \in Extractable /\ step = "done")
====
