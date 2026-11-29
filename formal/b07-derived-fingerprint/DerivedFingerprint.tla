---- MODULE DerivedFingerprint ----
EXTENDS Integers, FiniteSets

MinorCols == {"amount_minor", "base_amount_minor"}
NonMinorCols == {"name"}
AllCols == MinorCols \cup NonMinorCols
Builders == {"minorUnits", "bigint", "text"}

Imports == {"vocab_type_only", "db_client", "fetch_io"}

Accounts == {"a1", "a2"}
Amounts == {"neg100", "pos100"}
Currencies == {"GBP", "EUR"}
RawDescs == {"tesco", "TESCO_SPACES", "pending_tesco", "empty", "ws_only"}

Norm(d) ==
  IF d \in {"tesco", "TESCO_SPACES"} THEN "tesco"
  ELSE IF d = "pending_tesco" THEN "pending_tesco"
  ELSE "empty"

VARIABLES
  colBuilder,
  ledgerImports,
  observedFp

vars == <<colBuilder, ledgerImports, observedFp>>

Init ==
  /\ colBuilder = [c \in AllCols |-> IF c \in MinorCols THEN "minorUnits" ELSE "text"]
  /\ ledgerImports = {"vocab_type_only"}
  /\ observedFp = {}

VerifyMoneyColumn(col, builder) ==
  /\ col \in AllCols
  /\ builder \in Builders
  /\ (col \in MinorCols) <=> (builder = "minorUnits")
  /\ colBuilder' = [colBuilder EXCEPT ![col] = builder]
  /\ UNCHANGED <<ledgerImports, observedFp>>

AddLedgerImport(imp) ==
  /\ imp \in Imports
  /\ imp = "vocab_type_only"
  /\ ledgerImports' = ledgerImports \cup {imp}
  /\ UNCHANGED <<colBuilder, observedFp>>

ComputeFingerprint(acct, amt, cur, desc) ==
  /\ Cardinality(observedFp) < 2
  /\ acct \in Accounts
  /\ amt \in Amounts
  /\ cur \in Currencies
  /\ desc \in RawDescs
  /\ LET n == Norm(desc)
         fp == IF n = "empty" THEN <<>> ELSE <<acct, amt, cur, n>>
     IN observedFp' = observedFp \cup {[acct |-> acct, amt |-> amt, cur |-> cur, norm |-> n, fp |-> fp]}
  /\ UNCHANGED <<colBuilder, ledgerImports>>

Next ==
  \/ \E c \in AllCols, b \in Builders : VerifyMoneyColumn(c, b)
  \/ \E imp \in Imports : AddLedgerImport(imp)
  \/ \E a \in Accounts, m \in Amounts, cur \in Currencies, d \in RawDescs :
       ComputeFingerprint(a, m, cur, d)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ \A c \in AllCols : colBuilder[c] \in Builders
  /\ ledgerImports \subseteq Imports

MoneyThroughMinorUnitsSound ==
  \A c \in AllCols :
    (c \in MinorCols) <=> (colBuilder[c] = "minorUnits")

PureLedgerHasNoIo ==
  ledgerImports \subseteq {"vocab_type_only"}

FingerprintDeterministic ==
  \A r1, r2 \in observedFp :
    (r1.acct = r2.acct /\ r1.amt = r2.amt /\ r1.cur = r2.cur /\ r1.norm = r2.norm)
      => r1.fp = r2.fp

EmptyDescriptionYieldsNull ==
  \A r \in observedFp :
    (r.norm = "empty") <=> (r.fp = <<>>)

====
