# B14/S4 Refunds and spend

- `[criterion:B14-HISTORY]` A credit can use only visible purchases in its Space. Merchant history covers 180 days. A match also requires the same currency, sufficient amount and at most 90 days.
- `[criterion:B14-LOCK]` Link and unlink preserve each Split and the User's locks. An override wins over structural signals. Replay makes no second change.
- `[criterion:B14-RATE]` A match takes the purchase rate. An absent purchase snapshot blocks reuse. A retry or switch uses the purchase in the target Base currency. The report separates the FX difference from spend.

Each step models one committed change. The history classes distinguish an eligible purchase, an earlier outflow alone and an unrelated purchase. The two rates stand for the purchase date and the credit date.
