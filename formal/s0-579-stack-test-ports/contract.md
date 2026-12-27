# Stack test ports for #579

The Stack tests use the same lane C arguments for a new render, a forced render and the setup for `stack:down`.
Issue #579 sets the test bases. The block sizes and reservations come from `tooling/stack/lanes.ts` (D63, B04).
DZ-95 and ADR 0027 D3 require proof for this tooling change.

- `[criterion:TEST-PORT-RANGE]` Every port in 29920–29929 and 3590–3593 is below 32768, the start of the default Linux ephemeral range (`BelowEphemeralRange`).
- `[criterion:TEST-PORT-RESERVATIONS]` Neither block overlaps the default Stack, any Lane or any block in `FORBIDDEN_BASES` (`OutsideReservedBlocks`).
- `[criterion:RENDER-DIAGNOSTICS]` Each render assertion compares the exit code, stdout and stderr. A listener causes exit 2, empty stdout and a refusal on stderr that names the port (`FailureSurfacesDiagnostics`).

`Render` chooses no listener or one listener on any of the 14 ports. `CheckRender` records what the assertion receives.
The negative control restores the exit-code-only assertion in the setup for `stack:down`. TLC must report a violation of `FailureSurfacesDiagnostics`.

The range test in `new.test.ts` checks both blocks against the live Lane table. The render controls check the same arguments against the expected port map.
The model treats that map as one value and represents a refusal by its reason and port. It makes no claim about port availability, operating system settings or the test runner's output format.
