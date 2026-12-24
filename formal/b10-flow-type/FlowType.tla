---- MODULE FlowType ----

Overrides == {"none", "savings_investment"}
Kinds == {"standard", "transfer", "loan_interest", "refund"}
Codes == {"none", "bank_fee", "tax", "laundry"}
Modes == {"normal", "fee"}
SeriesStates == {"none", "unconfirmed", "essential", "income", "transfer"}
Defaults == {"none", "essential_regular", "fees_interest"}
Signs == {"in", "out"}
FlowTypes == {"savings_investment", "transfer", "fees_interest", "refund",
              "essential_regular", "income", "uncategorised"}

VARIABLES
  override,
  kind,
  code,
  mode,
  series,
  default,
  sign,
  refundable,
  hooked,
  flow,
  derived

vars == <<override, kind, code, mode, series, default, sign, refundable, hooked, flow, derived>>

FeeSignal == code # "tax" /\ (code = "bank_fee" \/ mode = "fee")

TypeOK ==
  /\ override \in Overrides
  /\ kind \in Kinds
  /\ code \in Codes
  /\ mode \in Modes
  /\ series \in SeriesStates
  /\ default \in Defaults
  /\ sign \in Signs
  /\ refundable \in BOOLEAN
  /\ hooked \in BOOLEAN
  /\ flow \in FlowTypes
  /\ derived \in BOOLEAN

OverrideTerminal == (derived /\ override # "none") => flow = override

TransferHidden == (derived /\ override = "none" /\ kind = "transfer") => flow = "transfer"

OnlyInstitutionFeeIsFee ==
  (derived /\ override = "none" /\ kind = "standard" /\ flow = "fees_interest")
    => \/ code = "bank_fee"
       \/ code \in {"none", "laundry"} /\ mode = "fee"
       \/ sign = "out" /\ default = "fees_interest"

RefundNeverIncome ==
  (derived /\ override = "none" /\ kind = "refund") => flow \in {"refund", "fees_interest"}

DefaultOnOutflowOnly ==
  (derived /\ override = "none" /\ kind = "standard" /\ sign = "in" /\ flow = "essential_regular")
    => series = "essential"

HookOnInflowOnly == hooked => (sign = "in" /\ kind = "refund")

Init ==
  /\ override \in Overrides
  /\ kind \in Kinds
  /\ code \in Codes
  /\ mode \in Modes
  /\ series \in SeriesStates
  /\ default \in Defaults
  /\ sign \in Signs
  /\ refundable \in BOOLEAN
  /\ hooked = FALSE
  /\ flow = "uncategorised"
  /\ derived = FALSE

AssignRefund ==
  /\ kind = "standard"
  /\ sign = "in"
  /\ refundable
  /\ kind' = "refund"
  /\ hooked' = TRUE
  /\ derived' = FALSE
  /\ UNCHANGED <<override, code, mode, series, default, sign, refundable, flow>>

Recategorise(next) ==
  /\ default' = next
  /\ derived' = FALSE
  /\ UNCHANGED <<override, kind, code, mode, series, sign, refundable, hooked, flow>>

Derive ==
  /\ flow' =
       IF override # "none" THEN override
       ELSE IF kind = "transfer" THEN "transfer"
       ELSE IF kind = "loan_interest" \/ FeeSignal THEN "fees_interest"
       ELSE IF kind = "refund" THEN "refund"
       ELSE IF series = "essential" THEN "essential_regular"
       ELSE IF series = "income" THEN "income"
       ELSE IF sign = "out" /\ default # "none" THEN default
       ELSE IF sign = "in" THEN "income"
       ELSE "uncategorised"
  /\ derived' = TRUE
  /\ UNCHANGED <<override, kind, code, mode, series, default, sign, refundable, hooked>>

Next ==
  \/ AssignRefund
  \/ \E next \in Defaults: Recategorise(next)
  \/ Derive

Spec == Init /\ [][Next]_vars

====
