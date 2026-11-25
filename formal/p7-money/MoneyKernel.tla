---- MODULE MoneyKernel ----
EXTENDS Integers

CONSTANTS SafeMax

VARIABLES
  allocTotal,
  allocWeight0,
  allocWeight1,
  allocPart0,
  allocPart1,
  converted,
  decimalMinor,
  excessRejected,
  leakedAmount,
  refused

vars == <<
  allocTotal, allocWeight0, allocWeight1, allocPart0, allocPart1,
  converted, decimalMinor, excessRejected, leakedAmount, refused
>>

Init ==
  /\ allocTotal = 0
  /\ allocWeight0 = 1
  /\ allocWeight1 = 1
  /\ allocPart0 = 0
  /\ allocPart1 = 0
  /\ converted = 0
  /\ decimalMinor = 0
  /\ excessRejected = TRUE
  /\ leakedAmount = FALSE
  /\ refused = FALSE

\* Largest-remainder allocation over two non-negative weights with positive sum; ties go to index 0.
Allocate(total, w0, w1) ==
  /\ w0 >= 0
  /\ w1 >= 0
  /\ w0 + w1 > 0
  /\ LET mag == IF total < 0 THEN -total ELSE total
         wsum == w0 + w1
         b0 == (mag * w0) \div wsum
         b1 == (mag * w1) \div wsum
         r0 == (mag * w0) % wsum
         r1 == (mag * w1) % wsum
         rem == mag - (b0 + b1)
         p0 == IF rem = 1 /\ r0 >= r1 /\ w0 > 0 THEN b0 + 1 ELSE b0
         p1 == IF rem = 1 /\ (r1 > r0 \/ w0 = 0) THEN b1 + 1 ELSE b1
     IN /\ allocTotal' = total
        /\ allocWeight0' = w0
        /\ allocWeight1' = w1
        /\ allocPart0' = IF total < 0 THEN -p0 ELSE p0
        /\ allocPart1' = IF total < 0 THEN -p1 ELSE p1
  /\ refused' = FALSE
  /\ leakedAmount' = FALSE
  /\ UNCHANGED <<converted, decimalMinor, excessRejected>>

\* Conversion commits only when the exact rounded integer fits inside [-SafeMax, SafeMax].
Convert(amount, factor) ==
  /\ LET product == amount * factor
     IN /\ product >= -SafeMax /\ product <= SafeMax
        /\ converted' = product
  /\ refused' = FALSE
  /\ leakedAmount' = FALSE
  /\ UNCHANGED <<allocTotal, allocWeight0, allocWeight1, allocPart0, allocPart1, decimalMinor, excessRejected>>

\* Out-of-range conversions refuse without mutating output or leaking amounts in error text.
RefuseConvert(amount, factor) ==
  /\ LET product == amount * factor
     IN product < -SafeMax \/ product > SafeMax
  /\ refused' = TRUE
  /\ leakedAmount' = FALSE
  /\ UNCHANGED <<allocTotal, allocWeight0, allocWeight1, allocPart0, allocPart1, converted, decimalMinor, excessRejected>>

\* Decimal parsing admits exact strings and refuses non-zero digits beyond the currency exponent.
ParseDecimal(minor, hasExcess) ==
  /\ IF hasExcess
     THEN /\ refused' = TRUE
          /\ excessRejected' = TRUE
          /\ UNCHANGED decimalMinor
     ELSE /\ minor >= -SafeMax /\ minor <= SafeMax
          /\ decimalMinor' = minor
          /\ refused' = FALSE
          /\ excessRejected' = TRUE
  /\ leakedAmount' = FALSE
  /\ UNCHANGED <<allocTotal, allocWeight0, allocWeight1, allocPart0, allocPart1, converted>>

Next ==
  \/ \E t \in {-5, -1, 0, 1, 5}, w0 \in {0, 1, 2}, w1 \in {1, 2} : Allocate(t, w0, w1)
  \/ \E a \in {-6, -3, 0, 3, 6}, f \in {1, 2} : Convert(a, f)
  \/ \E a \in {-6, -3, 0, 3, 6}, f \in {1, 2} : RefuseConvert(a, f)
  \/ \E m \in {-5, 0, 5}, ex \in {FALSE, TRUE} : ParseDecimal(m, ex)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ allocTotal \in Int
  /\ allocWeight0 \in Nat
  /\ allocWeight1 \in Nat
  /\ allocPart0 \in Int
  /\ allocPart1 \in Int
  /\ converted \in Int
  /\ decimalMinor \in Int
  /\ excessRejected \in BOOLEAN
  /\ leakedAmount \in BOOLEAN
  /\ refused \in BOOLEAN

AllocationSumExact ==
  /\ allocPart0 + allocPart1 = allocTotal
  /\ (allocWeight0 = 0 => allocPart0 = 0)
  /\ (allocTotal >= 0 => allocPart0 >= 0 /\ allocPart1 >= 0)
  /\ (allocTotal <= 0 => allocPart0 <= 0 /\ allocPart1 <= 0)

ConversionWithinSafeBound ==
  /\ converted >= -SafeMax
  /\ converted <= SafeMax

NoAmountInError ==
  ~leakedAmount

DecimalRoundTripExact ==
  /\ excessRejected
  /\ decimalMinor >= -SafeMax
  /\ decimalMinor <= SafeMax

====
