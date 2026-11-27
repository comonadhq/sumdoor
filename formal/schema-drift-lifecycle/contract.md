# S0 Contract — Schema-Drift CLI Concurrency and Timeout Lifecycle

## Domain boundaries

- **Context:** Programme gates (`docs/product/glossary.md`).
- **Criteria:**
  - `[criterion:DRIFT-TIMEOUT]`: `declarativeCheck` enforces a positive finite per-run `timeoutMs` (`DEFAULT_DECLARATIVE_TIMEOUT_MS = 120_000`), terminates stalled `supabase` child processes before rejecting, preserves the scratch directory, captures incremental partial output, and returns control so `limited()` releases its slot (`NoOrphanAfterSettle`, `ScratchKeptOnFailure`).
  - `[criterion:DRIFT-SIGKILL]`: When a timed-out `supabase` child ignores `SIGTERM`, `terminateCli` escalates to `SIGKILL` after `killGraceMs` (`DEFAULT_DECLARATIVE_KILL_GRACE_MS = 5_000`, or immediate `SIGKILL` when `killGraceMs === 0`) and awaits `run.exited` (`NoOrphanAfterSettle`).
  - `[criterion:DRIFT-ABORT]`: `declarativeCheck` refuses non-positive/non-finite `timeoutMs` or negative/non-finite `killGraceMs` with `RangeError` before spawning, rejects pre-aborted `AbortSignal` before spawning, and terminates a running child on mid-run abort while preserving the scratch directory (`NoOrphanAfterSettle`, `ScratchKeptOnFailure`).
  - `[criterion:DRIFT-SERIAL]`: `schema-drift.test.ts` serializes `declarativeCheck` invocations (`MAX_CONCURRENT_CLI = 1`) via a `while (running >= MAX_CONCURRENT_CLI)` gate and bounds `beforeAll`'s three runs (`3 × (90_000 + 5_000) < SLOW = 300_000`) so shadow stacks do not contend on a single Docker host and slots always release on error (`BoundedConcurrency`, `SlotCountMatchesActive`).
