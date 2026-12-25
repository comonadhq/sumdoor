# B08/S3 contract: the snapshot of the Daily balances and its two Doors

## Domain boundaries

- **Context:** Ledger (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B08-S3-ROLL]`: `rollAccount` gives each Daily balance from the anchors and the flows of one Account (I7). The model omits the amounts. The named cases of `I7_balance_roll_forward` hold them, and a pgTAP case derives each seeded day again in SQL.
  - `[criterion:B08-S3-RUNS]`: one run at a time rolls a Space (`OneRunRollsASpace`). After the last run ends well, the Daily balances hold each committed write (`LastWriteIsRolled`). A run with an earlier date never moves the latest day back (`LatestDayStays`). The model starts a run again after a failed one, and it omits what a failed run reports. A service test holds that report. An Account whose amounts leave the safe integers does not fail the run. The run keeps the rows of that Account, logs its id and rolls the others. The model omits this case, and a service test holds it.
  - `[criterion:B08-S3-EVENT]`: each run that wrote a Daily balance gives one event after its commit (`EachWritingRunIsRecorded`). The model omits a second delivery of one run. A test on the Trigger wrapper holds it. A Door writes the Activity of its write before it starts the run. The model omits the Activity of the write, and a Door test holds that order.
  - `[criterion:B08-S3-TRIGGERS]`: a Valuation, each of its inverses and a change that enables an Account start one run after commit. A write that rolls back starts none. The model has only writes that commit, and the Door tests hold the others. The model also omits a dispatch that fails after the commit, because `CommitWrite` always adds a run. The Door then answers 503 and the write stays stored (DS-215). The next write or the daily cron rolls the Space.
  - `[criterion:B08-S3-DOORS]`: `accounts.balances` and `accounts.history` answer one JSON on tRPC, REST, MCP and the CLI. A day with no known balance is absent or `not_available`, never 0. The model omits the Doors.
  - `[criterion:B08-S3-SEED]`: the seeded Daily balances are what the roll of the task gives on the seeded day. So a run on that day changes no row.
