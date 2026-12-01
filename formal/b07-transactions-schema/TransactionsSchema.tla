---- MODULE TransactionsSchema ----
EXTENDS Naturals

Spaces == {"s1", "s2"}
Accounts == {"a1", "a2"}
Currencies == {"XXX", "GBP", "USD"}
KnownCurrencies == {"GBP", "USD"}
AuthDates == {"d1"}
BookedDates == {"d2"}
Dates == AuthDates \cup BookedDates
Categories == {"cg", "c1", "c2"}
ProvIds == {"p1"}
Txns == {"t1", "t2"}
Roles == {"authenticated", "sumdoor_service", "sumdoor_jobs"}
DeleteRoles == {"sumdoor_service", "sumdoor_jobs"}

AccSpace(a) == IF a = "a1" THEN "s1" ELSE "s2"
CatSpace(c) == IF c = "cg" THEN "global" ELSE IF c = "c1" THEN "s1" ELSE "s2"

VARIABLES accCurrency, txPresent, txSpace, txAcc, txCurr, txProvId,
          txAuthDate, txBookedDate, txEffDate, txCat, txMergedInto,
          txSupersededBy, authDeleted

vars == <<accCurrency, txPresent, txSpace, txAcc, txCurr, txProvId,
          txAuthDate, txBookedDate, txEffDate, txCat, txMergedInto,
          txSupersededBy, authDeleted>>

Init ==
  /\ accCurrency = [a \in Accounts |-> IF a = "a1" THEN "XXX" ELSE "USD"]
  /\ txPresent = [t \in Txns |-> FALSE]
  /\ txSpace = [t \in Txns |-> "none"]
  /\ txAcc = [t \in Txns |-> "none"]
  /\ txCurr = [t \in Txns |-> "none"]
  /\ txProvId = [t \in Txns |-> "none"]
  /\ txAuthDate = [t \in Txns |-> "none"]
  /\ txBookedDate = [t \in Txns |-> "none"]
  /\ txEffDate = [t \in Txns |-> "none"]
  /\ txCat = [t \in Txns |-> "none"]
  /\ txMergedInto = [t \in Txns |-> "none"]
  /\ txSupersededBy = [t \in Txns |-> "none"]
  /\ authDeleted = FALSE

InsertTxn(t, s, a, c, pid, ad, bd, cat) ==
  /\ ~txPresent[t]
  /\ (t = "t2" => txPresent["t1"])
  /\ s = AccSpace(a)
  /\ c \in KnownCurrencies
  /\ c = accCurrency[a]
  /\ (ad # "none" \/ bd # "none")
  /\ (pid = "none" \/ \A u \in Txns : (txPresent[u] /\ txAcc[u] = a) => txProvId[u] # pid)
  /\ (cat = "none" \/ CatSpace(cat) = "global" \/ CatSpace(cat) = s)
  /\ txPresent' = [txPresent EXCEPT ![t] = TRUE]
  /\ txSpace' = [txSpace EXCEPT ![t] = s]
  /\ txAcc' = [txAcc EXCEPT ![t] = a]
  /\ txCurr' = [txCurr EXCEPT ![t] = c]
  /\ txProvId' = [txProvId EXCEPT ![t] = pid]
  /\ txAuthDate' = [txAuthDate EXCEPT ![t] = ad]
  /\ txBookedDate' = [txBookedDate EXCEPT ![t] = bd]
  /\ txEffDate' = [txEffDate EXCEPT ![t] = IF ad # "none" THEN ad ELSE bd]
  /\ txCat' = [txCat EXCEPT ![t] = cat]
  /\ UNCHANGED <<accCurrency, txMergedInto, txSupersededBy, authDeleted>>

LinkMerged(t, target) ==
  /\ txPresent[t]
  /\ txPresent[target]
  /\ target # t
  /\ txMergedInto[t] = "none"
  /\ txMergedInto[target] = "none"
  /\ txSupersededBy[target] = "none"
  /\ txSpace[target] = txSpace[t]
  /\ txMergedInto' = [txMergedInto EXCEPT ![t] = target]
  /\ UNCHANGED <<accCurrency, txPresent, txSpace, txAcc, txCurr, txProvId,
                 txAuthDate, txBookedDate, txEffDate, txCat, txSupersededBy, authDeleted>>

LinkSuperseded(t, target) ==
  /\ txPresent[t]
  /\ txPresent[target]
  /\ target # t
  /\ txSupersededBy[t] = "none"
  /\ txMergedInto[target] = "none"
  /\ txSupersededBy[target] = "none"
  /\ txSpace[target] = txSpace[t]
  /\ txSupersededBy' = [txSupersededBy EXCEPT ![t] = target]
  /\ UNCHANGED <<accCurrency, txPresent, txSpace, txAcc, txCurr, txProvId,
                 txAuthDate, txBookedDate, txEffDate, txCat, txMergedInto, authDeleted>>

DeleteTxn(r, t) ==
  /\ r \in DeleteRoles
  /\ txPresent[t]
  /\ \A u \in Txns : txPresent[u] => (txMergedInto[u] # t /\ txSupersededBy[u] # t)
  /\ txPresent' = [txPresent EXCEPT ![t] = FALSE]
  /\ txSpace' = [txSpace EXCEPT ![t] = "none"]
  /\ txAcc' = [txAcc EXCEPT ![t] = "none"]
  /\ txCurr' = [txCurr EXCEPT ![t] = "none"]
  /\ txProvId' = [txProvId EXCEPT ![t] = "none"]
  /\ txAuthDate' = [txAuthDate EXCEPT ![t] = "none"]
  /\ txBookedDate' = [txBookedDate EXCEPT ![t] = "none"]
  /\ txEffDate' = [txEffDate EXCEPT ![t] = "none"]
  /\ txCat' = [txCat EXCEPT ![t] = "none"]
  /\ txMergedInto' = [txMergedInto EXCEPT ![t] = "none"]
  /\ txSupersededBy' = [txSupersededBy EXCEPT ![t] = "none"]
  /\ authDeleted' = (authDeleted \/ r = "authenticated")
  /\ UNCHANGED <<accCurrency>>

ChangeAccountCurrency(a, c) ==
  /\ accCurrency[a] = "XXX"
  /\ c \in KnownCurrencies
  /\ \A t \in Txns : ~(txPresent[t] /\ txAcc[t] = a)
  /\ accCurrency' = [accCurrency EXCEPT ![a] = c]
  /\ UNCHANGED <<txPresent, txSpace, txAcc, txCurr, txProvId,
                 txAuthDate, txBookedDate, txEffDate, txCat, txMergedInto,
                 txSupersededBy, authDeleted>>

Next ==
  \/ \E t \in Txns, s \in Spaces, a \in Accounts, c \in KnownCurrencies,
        pid \in ProvIds \cup {"none"}, ad \in AuthDates \cup {"none"},
        bd \in BookedDates \cup {"none"}, cat \in Categories \cup {"none"} :
       InsertTxn(t, s, a, c, pid, ad, bd, cat)
  \/ \E t \in Txns, target \in Txns : LinkMerged(t, target)
  \/ \E t \in Txns, target \in Txns : LinkSuperseded(t, target)
  \/ \E r \in Roles, t \in Txns : DeleteTxn(r, t)
  \/ \E a \in Accounts, c \in KnownCurrencies : ChangeAccountCurrency(a, c)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ accCurrency \in [Accounts -> Currencies]
  /\ txPresent \in [Txns -> BOOLEAN]
  /\ txSpace \in [Txns -> Spaces \cup {"none"}]
  /\ txAcc \in [Txns -> Accounts \cup {"none"}]
  /\ txCurr \in [Txns -> Currencies \cup {"none"}]
  /\ txProvId \in [Txns -> ProvIds \cup {"none"}]
  /\ txAuthDate \in [Txns -> AuthDates \cup {"none"}]
  /\ txBookedDate \in [Txns -> BookedDates \cup {"none"}]
  /\ txEffDate \in [Txns -> Dates \cup {"none"}]
  /\ txCat \in [Txns -> Categories \cup {"none"}]
  /\ txMergedInto \in [Txns -> Txns \cup {"none"}]
  /\ txSupersededBy \in [Txns -> Txns \cup {"none"}]
  /\ authDeleted \in BOOLEAN

EffectiveDateSound ==
  \A t \in Txns :
    txPresent[t] =>
      /\ (txAuthDate[t] # "none" \/ txBookedDate[t] # "none")
      /\ txEffDate[t] = IF txAuthDate[t] # "none" THEN txAuthDate[t] ELSE txBookedDate[t]
      /\ txEffDate[t] # "none"

CurrencyAndAccountBound ==
  \A t \in Txns :
    txPresent[t] =>
      /\ txCurr[t] \in KnownCurrencies
      /\ txCurr[t] # "XXX"
      /\ txCurr[t] = accCurrency[txAcc[t]]
      /\ txSpace[t] = AccSpace(txAcc[t])

ProviderIdentityUnique ==
  \A t \in Txns, u \in Txns :
    (txPresent[t] /\ txPresent[u] /\ t # u /\ txAcc[t] = txAcc[u] /\ txProvId[t] # "none")
      => txProvId[t] # txProvId[u]

CategoryLineageValid ==
  \A t \in Txns :
    (txPresent[t] /\ txCat[t] # "none")
      => (CatSpace(txCat[t]) = "global" \/ CatSpace(txCat[t]) = txSpace[t])

SelfAndCrossSpaceLinksRefused ==
  \A t \in Txns :
    txPresent[t] =>
      /\ (txMergedInto[t] # "none" =>
            txMergedInto[t] # t /\ txPresent[txMergedInto[t]] /\ txSpace[txMergedInto[t]] = txSpace[t])
      /\ (txSupersededBy[t] # "none" =>
            txSupersededBy[t] # t /\ txPresent[txSupersededBy[t]] /\ txSpace[txSupersededBy[t]] = txSpace[t])

AuthRoleNeverDeletes == ~authDeleted

====
