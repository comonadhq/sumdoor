# B10/S5 Contract: the Category Doors, the Confirm token and the two gates

## Domain boundaries

- **Context:** the Enrichment context of `docs/product/glossary.md`.
- **Criteria:**
  - `[criterion:B10-S5-CONFIRM-DOOR]`: a Door with `confirm` deletes nothing without a valid Confirm token. A Door that never asks for the token fails and keeps no write (`DeleteNeedsToken`).
  - `[criterion:B10-S5-CONFIRM]`: on each of the four Doors the first call states the effect and deletes nothing (`DeleteNeedsToken`).
  - `[criterion:B10-S5-IN-USE]`: a Category that a child, a Transaction or a Split names answers 409 and gets no token (`UsedCategoryStays`, `NoTokenForRefusedDelete`).
  - `[criterion:B10-S5-AUDIT]`: each committed mutation leaves one audit-band Activity with its `undo` (`EachCommitIsAudited`).
  - `[criterion:B10-S5-UNDO]`: each inverse operation restores the earlier row, or refuses and changes nothing.
  - `[criterion:B10-S5-READ-BACK]`: a write on one Door reads back the same on all four.
  - `[criterion:B10-S5-LIST-REACH]`: `seeded` splits the list in two parts. MCP returns each part up to its response limit, which holds the seeded Categories of one country.
  - `[criterion:B10-S5-ONE-400]`: each refused `parentId` answers one body.
  - `[criterion:B10-S5-ONE-403]`: a missing, a foreign and a seeded Category answer one body, and no row changes.
  - `[criterion:B10-S5-MAPPING-COUNTRY]`: the map row of the home country wins over the row for every market.
  - `[criterion:B10-S5-BY-IDS]`: `categoriesByIds` gives no Category of another Space to a role that RLS does not filter.
  - `[criterion:B10-S5-MAP-COVERAGE]`: each Provider code of the two lists has a map row.
  - `[criterion:B10-S5-GLOBALS]`: only the Platform services write a global table, and a job body writes only the three globals of ADR 0005 D3 (`GlobalsKeepTheirWriters`).
  - `[criterion:B10-S5-CHIP]`: each Flow type shows its own word and its own tone.
