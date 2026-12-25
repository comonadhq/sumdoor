---- MODULE FxDoors ----
EXTENDS Naturals

Quotes == {"GBP", "JPY"}
Currencies == Quotes \cup {"EUR"}
LastDay == 2
Days == 1..LastDay
NoDay == 0

VARIABLES today, loaded, rates, phase, scoped, from, to, asked, day, answer, kind, rateDay

vars == <<today, loaded, rates, phase, scoped, from, to, asked, day, answer, kind, rateDay>>

TypeOK ==
  /\ today \in Days
  /\ loaded \in SUBSET Days
  /\ rates \in [Days -> SUBSET Quotes]
  /\ phase \in {"idle", "asked", "dated", "answered"}
  /\ scoped \in BOOLEAN
  /\ from \in Currencies
  /\ to \in Currencies
  /\ asked \in Days \cup {NoDay}
  /\ day \in Days \cup {NoDay}
  /\ answer \in {"none", "refused", "missing", "ready"}
  /\ kind \in {"none", "itself", "pair"}
  /\ rateDay \in Days \cup {NoDay}

Init ==
  /\ today = 1
  /\ loaded = {}
  /\ rates = [d \in Days |-> {}]
  /\ phase = "idle"
  /\ scoped = FALSE
  /\ from = "EUR"
  /\ to = "EUR"
  /\ asked = NoDay
  /\ day = NoDay
  /\ answer = "none"
  /\ kind = "none"
  /\ rateDay = NoDay

LatestDay(d) ==
  LET known == {l \in loaded : l <= d}
  IN IF known = {} THEN NoDay ELSE CHOOSE l \in known : \A k \in known : k <= l

HasRate(code, d) == d # NoDay /\ (code = "EUR" \/ code \in rates[d])

LoadDay(d, published) ==
  /\ d <= today
  /\ d \notin loaded
  /\ published # {}
  /\ loaded' = loaded \cup {d}
  /\ rates' = [rates EXCEPT ![d] = published]
  /\ UNCHANGED <<today, phase, scoped, from, to, asked, day, answer, kind, rateDay>>

PassDay ==
  /\ today < LastDay
  /\ today' = today + 1
  /\ UNCHANGED <<loaded, rates, phase, scoped, from, to, asked, day, answer, kind, rateDay>>

Ask(s, f, t, a) ==
  /\ phase = "idle"
  /\ phase' = "asked"
  /\ scoped' = s
  /\ from' = f
  /\ to' = t
  /\ asked' = a
  /\ UNCHANGED <<today, loaded, rates, day, answer, kind, rateDay>>

RefuseScope ==
  /\ phase = "asked"
  /\ ~scoped
  /\ phase' = "answered"
  /\ answer' = "refused"
  /\ UNCHANGED <<today, loaded, rates, scoped, from, to, asked, day, kind, rateDay>>

ResolveDay ==
  /\ phase = "asked"
  /\ scoped
  /\ phase' = "dated"
  /\ day' = IF asked = NoDay THEN today ELSE asked
  /\ UNCHANGED <<today, loaded, rates, scoped, from, to, asked, answer, kind, rateDay>>

AnswerItself ==
  /\ phase = "dated"
  /\ from = to
  /\ phase' = "answered"
  /\ answer' = "ready"
  /\ kind' = "itself"
  /\ rateDay' = day
  /\ UNCHANGED <<today, loaded, rates, scoped, from, to, asked, day>>

AnswerRate ==
  /\ phase = "dated"
  /\ from # to
  /\ HasRate(from, LatestDay(day))
  /\ HasRate(to, LatestDay(day))
  /\ phase' = "answered"
  /\ answer' = "ready"
  /\ kind' = "pair"
  /\ rateDay' = LatestDay(day)
  /\ UNCHANGED <<today, loaded, rates, scoped, from, to, asked, day>>

AnswerMissing ==
  /\ phase = "dated"
  /\ from # to
  /\ ~(HasRate(from, LatestDay(day)) /\ HasRate(to, LatestDay(day)))
  /\ phase' = "answered"
  /\ answer' = "missing"
  /\ UNCHANGED <<today, loaded, rates, scoped, from, to, asked, day, kind, rateDay>>

EndCall ==
  /\ phase = "answered"
  /\ phase' = "idle"
  /\ scoped' = FALSE
  /\ from' = "EUR"
  /\ to' = "EUR"
  /\ asked' = NoDay
  /\ day' = NoDay
  /\ answer' = "none"
  /\ kind' = "none"
  /\ rateDay' = NoDay
  /\ UNCHANGED <<today, loaded, rates>>

Next ==
  \/ \E d \in Days, published \in SUBSET Quotes : LoadDay(d, published)
  \/ PassDay
  \/ \E s \in BOOLEAN, f \in Currencies, t \in Currencies, a \in Days \cup {NoDay} : Ask(s, f, t, a)
  \/ RefuseScope
  \/ ResolveDay
  \/ AnswerItself
  \/ AnswerRate
  \/ AnswerMissing
  \/ EndCall

Spec == Init /\ [][Next]_vars

NoFigureWithoutRate ==
  (answer = "ready" /\ from # to) => (HasRate(from, rateDay) /\ HasRate(to, rateDay))

OneOnlyIntoItself == kind = "itself" => from = to

ScopeBeforeRate == answer \in {"missing", "ready"} => scoped

NoRateAfterItsDay == answer = "ready" => rateDay <= day
====
