# B14/S3 Detection and Ledger reads

- `[criterion:B14-LINK]` The task accepts one source ID or a Base currency. Detection links the two eligible legs once, in either order. The Cash rule uses the number of eligible Accounts.
- `[criterion:B14-MOVE]` A new canonical ID takes the link and the ordered refusal key. A mirror changes the balance only after commit. A retry uses the same balance key.
- `[criterion:B14-READ]` A report keeps both legs across a date boundary. Neither leg contributes to spend. A read uses one Space. It identifies held money and stale snapshots.
- `[criterion:B14-RATES]` A rate change or a new Base currency can change the spread. Repeating a rebuild with the same inputs leaves the pair intact.
- `[criterion:B14-UNDO]` Import undo keeps the linked leg. Each Door gives the same reason. A Split takes precedence.

Each model step represents one commit or one child delivery. A change to the active currency or rate can leave an older value in storage. A missing rate removes both spread fields on rebuild. The report tests check the currency on that value before use. The model flags any spread write that repeats the current value. The replay invariant forbids that write.
