# Studio configuration contract

**What:** local Studio retains an explicit empty provider key.
**Why:** omission and environment references allow a provider key from the environment.
**How:** retain Studio enabled and check committed and rendered configurations.

ADR 0005 D6 governs the runtime inventory. Its Proposed decision reached main before this change.
ADR 0010 D4 ratifies that integrated proposal. Neither authority file changes here.
The manifest selects the unchanged records at the fixed base, without a metadata exception.

### Formal claim

[criterion:STUDIO-empty] The committed configuration and default and lane renders use a literal empty Studio key.
[criterion:STUDIO-enabled] Studio remains enabled in all three configurations.
[criterion:STUDIO-parser] Resolved matches all six actual parser classes, including rejected initial states.
`formal/studio/Studio.tla` and `formal/studio/Studio.cfg` check `ExplicitEmpty` and `StudioAvailable`.
The model represents three sources, three key modes, both environment classes, and both enabled states.
`Admit` accepts only an enabled configuration with an explicit empty key.
`Resolved` abstracts the CLI 2.117.0 parser rule with a non-secret sentinel.
There is no fairness or liveness claim.

### Category composition

`renderConfig` in `tooling/stack/render.ts` maps a template string and readonly value map to `Rendered`.
`configValues` and `laneConfigValues` supply the real maps used by the existing typed witness.
`tooling/stack/render.test.ts` calls those functions and compares parsed configuration values.
The pure arrow has no filesystem, process, database, or network effects.
File reads and the CLI parser probe are external effects.
Equality is structural over the renderer result and parsed configuration values.
This change introduces no custom composition operator, functor, or monad.
All eight algebraic laws are inapplicable to this single pure arrow claim.
The renderer hides placeholder accounting. Deletion duplicates that check in its callers.

### Implementation correspondence

`Admit` corresponds to the `test` invocation named `[control:studio-empty]` and its enabled and empty assertions.
Each source represents one consumer path in that test.
The committed file and template hold the literal value. Rendering substitutes unrelated placeholders.
`Resolved` represents explicit empty, environment reference, and omitted-field cases in the isolated pinned parser probe.
The retained probe checks all three cases with Studio enabled and a fixed non-secret sentinel.
The CLI merges its template defaults before decoding. Omission supplies the same reference as an explicit environment setting.
An absent or empty environment leaves both reference classes unresolved. An explicit empty key stays empty in both environment classes.
That probe establishes parser behavior only. It does not establish Studio UI or provider network behavior.
`formal/studio/spec-drift.json` links the literal-key and enabled criteria to the renderer control.
The model explores rejected configurations too. Only admitted configurations must satisfy the selected invariants.

### Verification

Run `bun test tooling/stack/render.test.ts` through the normal tooling gate.
The control must fail against the original reference before both settings change.
Independently remove each key line in an owned temporary fixture and require that same control to fail.
Disable Studio in each selected source and require failure before restoration passes.
Authenticate the retained CLI 2.117.0 parser source and its three sentinel cases separately.
Run `tooling/stack/studio-parser-correspondence.ts` with the pinned archive, jar, and isolated Go caches.
It observes all six mode/environment cases through the real parser and checks `Resolved` across every state, including rejected initial states.
`formal/studio/parser_probe_test.go` supplies those observations. The checker derives its expected classes from the observed results, not a copied model formula.
Run current proof, the profile gates, and `bun run docs:check`.
The named mutation removes the empty-mode guard in `Admit` and must violate `ExplicitEmpty`.
The restored positive run must return the same state counts.
Bounded model success supplies no hosted CI, full runtime, readiness, Shipping, or merge authority.
