---- MODULE AccountCurrencyAndSpaceKeys ----
EXTENDS Naturals

Spaces == {"s1", "s2"}
Wallets == {"w1", "w2"}
Accounts == {"a1", "a2"}
Currencies == {"XXX", "GBP", "USD"}
KnownCurrencies == {"GBP", "USD"}

WalletSpace(w) == IF w = "w1" THEN "s1" ELSE "s2"
AccSpace(a) == IF a = "a1" THEN "s1" ELSE "s2"

VARIABLES accCurrency, lockedCurrency, accWallet, balCurrency, valCurrency

vars == <<accCurrency, lockedCurrency, accWallet, balCurrency, valCurrency>>

Init ==
  /\ accCurrency = [a \in Accounts |-> IF a = "a1" THEN "XXX" ELSE "GBP"]
  /\ lockedCurrency = accCurrency
  /\ accWallet = [a \in Accounts |-> "none"]
  /\ balCurrency = [a \in Accounts |-> "none"]
  /\ valCurrency = [a \in Accounts |-> "none"]

ChangeAccountCurrency(a, c) ==
  /\ a \in Accounts
  /\ c \in KnownCurrencies
  /\ accCurrency[a] = "XXX"
  /\ balCurrency[a] = "none"
  /\ valCurrency[a] = "none"
  /\ accCurrency' = [accCurrency EXCEPT ![a] = c]
  /\ lockedCurrency' = [lockedCurrency EXCEPT ![a] = IF lockedCurrency[a] = "XXX" THEN c ELSE lockedCurrency[a]]
  /\ UNCHANGED <<accWallet, balCurrency, valCurrency>>

AttachWallet(a, w) ==
  /\ a \in Accounts
  /\ w \in Wallets
  /\ WalletSpace(w) = AccSpace(a)
  /\ accWallet' = [accWallet EXCEPT ![a] = w]
  /\ UNCHANGED <<accCurrency, lockedCurrency, balCurrency, valCurrency>>

WriteDailyBalance(a, c) ==
  /\ a \in Accounts
  /\ c \in KnownCurrencies
  /\ c = accCurrency[a]
  /\ balCurrency' = [balCurrency EXCEPT ![a] = c]
  /\ UNCHANGED <<accCurrency, lockedCurrency, accWallet, valCurrency>>

WriteValuation(a, c) ==
  /\ a \in Accounts
  /\ c \in KnownCurrencies
  /\ c = accCurrency[a]
  /\ valCurrency' = [valCurrency EXCEPT ![a] = c]
  /\ UNCHANGED <<accCurrency, lockedCurrency, accWallet, balCurrency>>

Next ==
  \/ \E a \in Accounts, c \in KnownCurrencies : ChangeAccountCurrency(a, c)
  \/ \E a \in Accounts, w \in Wallets : AttachWallet(a, w)
  \/ \E a \in Accounts, c \in KnownCurrencies : WriteDailyBalance(a, c)
  \/ \E a \in Accounts, c \in KnownCurrencies : WriteValuation(a, c)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ accCurrency \in [Accounts -> Currencies]
  /\ lockedCurrency \in [Accounts -> Currencies]
  /\ accWallet \in [Accounts -> Wallets \cup {"none"}]
  /\ balCurrency \in [Accounts -> Currencies \cup {"none"}]
  /\ valCurrency \in [Accounts -> Currencies \cup {"none"}]

AccountCurrencyImmutableOnceKnown ==
  \A a \in Accounts : lockedCurrency[a] # "XXX" => accCurrency[a] = lockedCurrency[a]

ChildCurrencyMatchesAccount ==
  \A a \in Accounts :
    /\ (balCurrency[a] # "none" => balCurrency[a] = accCurrency[a])
    /\ (valCurrency[a] # "none" => valCurrency[a] = accCurrency[a])

ChildNeverXXX ==
  \A a \in Accounts : balCurrency[a] # "XXX" /\ valCurrency[a] # "XXX"

SameSpaceParentBinding ==
  \A a \in Accounts : accWallet[a] # "none" => WalletSpace(accWallet[a]) = AccSpace(a)

====
