# Programme Gate configuration obligation

[criterion:studio-explicit] Default and newly rendered configurations keep Studio enabled and use an explicit empty provider-key setting.

Model artifacts: `formal/programme-gates/ProgrammeGate.tla`, `formal/programme-gates/ProgrammeGate.cfg`, and `formal/programme-gates/spec-drift.json`.

### Formal claim

ADR 0010 D4 ratifies the integrated Proposed ADR 0005 D6. Its complete authority bytes remain unchanged.
ADR 0005 D6 governs the refusal of provider keys outside the accepted Gateway path.
The Programme Gate configuration input is the template plus the rendering values.
### Category composition

`renderConfig` is the pure typed arrow from these inputs to `Rendered`.
The normal compiler checks its test witness in `tooling/stack/render.test.ts`.
Equality is structural equality of the parsed configuration, checked by existing renderer controls.
No custom composition, functor or monad is introduced.

### Implementation correspondence

`Render` abstracts observation of the Studio provider lookup after rendering the fixed empty setting.
The implementation control binds that model precondition to the actual default and fresh lane configuration.
The pinned CLI parser sentinel probe separately checks the meaning of an explicit empty setting.
The model assumes parser semantics and correct placeholder substitution. It does not model the CLI or its environment.
`NoProviderRead` requires no lookup after rendering. The negative control changes that observation to a lookup.
The source file, template, test, manifest and model preserve every other configuration field.
The unchanged existing renderer equality and planted-change controls check preservation separately.
Deleting the renderer would duplicate placeholder validation across stack callers.
A new configuration wrapper would add no rule, so none is introduced.
No model result proves runtime activation, hosted behavior, readiness, Shipping or merge authority.

### Verification

Run `tooling/stack/render.test.ts` and the named model control.
Run every applicable repository gate separately.
