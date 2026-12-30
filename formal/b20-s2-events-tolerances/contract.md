# Changes to a Recurring series

- [criterion:I8-MEMBERSHIP] For fixed and variable payments, keep the nearest last amount within 25% in either direction. At exactly 25%, record a price change. Keep the target Account separate from the payer. Round both bounds inwards from the last amount. If any payment in the group has `amount_agnostic`, keep one series. Its rule accepts amounts from 0 through the largest observed amount plus 25%.

  A Merchant with no name key uses `merchant:<id>`. A change of payer preserves the members.
- [criterion:I8-VARIATION] Compare each amount with the previous amount before you learn from it. Start at 2% for fixed payments and 40% for variable payments. The same rules apply to income. From payment three, round the population coefficient of variation up to a whole percent between 2 and 40. Use integer squares to compare the percentages. A Category with `amount_agnostic` keeps 40% and suppresses price alerts.
- [criterion:I8-SCHEDULE] Count the gaps through each payment. Advance one, three or twelve months for monthly, quarterly or annual payments. Then skip months outside the plan. December and January are consecutive. A three-month gap counts as quarterly unless a monthly pause or an uneven plan explains it.

  An irregular plan uses the same window for matching and misses. Allow four days for intervals through 45 days, seven through 120 and fourteen for longer intervals. A plan with a two-month minimum gap follows its listed months.

  Preserve the last observed day when a shorter month ends before it. A day of 28 or 30 stays valid without evidence of a later day. If a payment crosses a month within its window, use the scheduled month for the next forecast.

  For two payments per month, keep both days. If two pairs fit the same number of gaps, prefer the pair with more exact matches. A payment on the last day of a short month matches a later day exactly.

  A ten-month year from April skips February and March. After 1 January, expect 1 April. The window ends on 5 April, so a miss starts on 6 April. Without a cadence or a hint, the next date stays unknown.
- [criterion:I8-EVENTS] Record each change on its Transaction date. A series matures once at three payments or two annual payments. Record one miss after the window and one tombstone after 1.5 periods. Count the extra half period from the due date. Keep a mute. A later payment resumes the series once.

  For monthly bills, use the length of the due month. For quarterly and annual bills, measure to the next regular date before you skip months. A bill due on 30 April stays active through 15 May. The series ends on 16 May.

- [criterion:I8-REPEAT] Read canonical IDs in date and ID order through the supplied date. Permutations and repeats give identical events and rules. Keep the detector pure. Reject a bad fixture with only a case ID.

The model starts after two monthly payments of 100. It tries a third payment and a repeat of its ID.
The next date falls on day 30 or on 30 April after a pause from 31 January. February has 28 or 29 days. The tests use actual dates and all cadence windows.

Run `bun run eval:recurring` for the synthetic histories. Cases L01 to L25 check dates, tolerances and event order.
