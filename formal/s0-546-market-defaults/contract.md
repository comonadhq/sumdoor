# Market defaults gate for #546

ADR 0012 D1 defines the market literals and the paths that the gate scans.
ADR 0023 D5 defines the source locale.

- `[criterion:S546-SCAN]` The gate refuses each quoted market literal and `6 April` in a tracked or new file.
  It accepts clean text and skips the exempt paths.
- `[criterion:S546-DATE]` The gate refuses `06 April`. It accepts `16 April` and `26 April`.
- `[criterion:S546-BASELINE]` The baseline must be empty. A stale line fails. A line that names a file with a literal also fails.

The model checks one file at a time. Any single violation fails the gate.
The tests exercise Git, the path rules and each quote style.
The model groups those inputs by path and text. It does not model the file system or the contents of the locale manifest.

The negative control sets `MatchPadded` to `FALSE` in `MarketDefaultsNegative.cfg`.
This restores the old result for `06 April` and violates `RefusesPaddedDate`.
