# B10/S2 Contract: market reference files, generated seeds and their gates

## Domain boundaries

- **Context:** the Enrichment context of `docs/product/glossary.md`, with the Platform globals that B10 writes.
- **Criteria:**
  - `[criterion:B10-S2-SEED-DRIFT]`: `seed/markets/*.sql` and the newest generated seed migration each equal what the reference files generate. The gate reds when either output differs (`AdmittedOutputsEqualReference`).
  - `[criterion:B10-S2-SEED-REPLAY]`: after a replay of the migrations, each seeded table holds exactly the generated global rows. A second load changes no row and no Space Category (`DeployedRowsEqualReference`, `ReloadChangesNoRow`, `SpaceRowUntouched`).
  - `[criterion:B10-S2-VERIFIED-ONLY]`: a record marked `verified: false` generates no row, and the generator names it (`UnverifiedNeverSeeded`).
  - `[criterion:B10-S2-REFERENCE-REFUSED]`: the generator refuses a reference file that breaks a rule of the B10 brief, and it then writes nothing.
  - `[criterion:B10-S2-MARKET-LITERALS]`: `tooling/market-defaults.test.ts` refuses a market literal in code outside the exempt paths of the B10 brief. The baseline only gets shorter.
