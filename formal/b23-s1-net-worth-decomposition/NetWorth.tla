---- MODULE NetWorth ----
EXTENDS Integers

Moves == {<<0, 0, 0>>, <<1, 0, 0>>, <<-1, 0, 0>>, <<2, 2, 2>>, <<-2, 2, -2>>}
RatePaths == {<<2, 1, 3>>, <<3, 2, 1>>, <<1, 1, 1>>, <<2, 2, 2>>}
Gaps == {<<3, "none">>, <<0, "history_shallow">>, <<1, "no_balance">>,
         <<0, "invalid_range">>, <<0, "invalid_currency">>,
         <<1, "missing_price">>, <<2, "coverage_changed">>, <<2, "unexplained">>}
        \cup {<<d, "missing_rate">> : d \in 0..2}

VARIABLES sign, opening, rates, moves, gap, day, answer
inputs == <<sign, opening, rates, moves, gap>>
vars == <<inputs, day, answer>>
Zero == [flows |-> 0, market |-> 0, fx |-> 0, adjustments |-> 0]

EvenHalf(n) ==
  LET magnitude == IF n < 0 THEN -n ELSE n
      q == magnitude \div 2
      rounded == IF magnitude % 2 = 1 /\ q % 2 = 1 THEN q + 1 ELSE q
  IN IF n < 0 THEN -rounded ELSE rounded

Value(amount, d) == sign * EvenHalf(amount * rates[d+1])
Move(d) == sign * moves[d][1] + moves[d][2] + moves[d][3]
Balance(d) == CASE d = 0 -> opening
                [] d = 1 -> opening + Move(1)
                [] d = 2 -> opening + Move(1) + Move(2)
Worth(d) == Value(Balance(d), d)

Parts(d) ==
  LET prior == Balance(d-1)
      repriced == Value(prior, d)
      funded == prior + sign * moves[d][1]
      marked == funded + moves[d][2]
  IN [flows |-> Value(funded, d) - repriced,
      market |-> Value(marked, d) - Value(funded, d),
      fx |-> repriced - Worth(d-1),
      adjustments |-> Worth(d) - Value(marked, d)]

Total(p) == p.flows + p.market + p.fx + p.adjustments

Init ==
  /\ sign \in {-1, 1}
  /\ opening \in {0, 1, 5}
  /\ rates \in RatePaths
  /\ moves \in [1..2 -> Moves]
  /\ gap \in Gaps
  /\ day = -1
  /\ answer = [state |-> "start"]

Done == day = 2 \/ answer.state = "not_available"

Observe ==
  /\ ~Done
  /\ UNCHANGED inputs
  /\ day' = day + 1
  /\ answer' = IF day' = gap[1]
               THEN [state |-> "not_available", reason |-> gap[2]]
               ELSE IF day' = 0 THEN [state |-> "ready", parts |-> Zero]
               ELSE LET p == answer.parts
                        step == Parts(day')
                    IN [state |-> "ready",
                        parts |-> [flows |-> p.flows + step.flows,
                                   market |-> p.market + step.market,
                                   fx |-> p.fx + step.fx,
                                   adjustments |-> p.adjustments + step.adjustments]]

Next == Observe \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ day \in -1..2
  /\ answer.state \in {"start", "ready", "not_available"}
  /\ answer.state = "ready" => answer.parts \in [DOMAIN Zero -> Int]

SignedChange ==
  answer.state = "ready" =>
    /\ Total(answer.parts) = Worth(day) - Worth(0)
    /\ \A d \in 1..day : Total(Parts(d)) = Worth(d) - Worth(d-1)

RangeAdditive ==
  day = 2 /\ answer.state = "ready" =>
    \A key \in DOMAIN Zero : answer.parts[key] = Parts(1)[key] + Parts(2)[key]

ExplicitGap ==
  IF day < 0 THEN answer.state = "start"
  ELSE IF day < gap[1] THEN answer.state = "ready"
  ELSE answer = [state |-> "not_available", reason |-> gap[2]]

MissingRateBlocks ==
  Done /\ gap[2] = "missing_rate" =>
    /\ day = gap[1]
    /\ answer.state = "not_available"
    /\ "parts" \notin DOMAIN answer
====
