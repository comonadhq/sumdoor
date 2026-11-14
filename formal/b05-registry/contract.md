# B05/S2 registry proof contract

ADR 0010 D4 ratifies an engineering proposal when its documentation reaches main.
ADR 0006 D1 and D2 are on main at the fixed base `51f431005024d21e00dc0684c7ddf127066a76bb` and govern this candidate.
ADR 0006 stays Proposed, and ADR 0010 stays Accepted.
This candidate adds its explanation to the proof notes under ADR 0010 D4.
In ADR 0006 it changes the value of the Landed header and adds one in-place block under D2 (ADR 0010 D6).
Source: the B05 Registry and Scopes contract rows and the S2 Gate line.

## Obligations

- [criterion:R-scope] Boot refuses a door on REST or MCP that declares no scope or an unknown one.
- [criterion:R-stream] Boot refuses a subscription that its meta puts on REST or MCP.
- [criterion:R-admit] Boot admits a door with a known scope and keeps an unexposed procedure out of the registry.
- [criterion:Q-query] A query array arrives from repeated keys, the document advertises that form, and a malformed JSON value gives a 400 reason.
- [criterion:O-document] `/openapi.json` validates as OpenAPI 3.1, and the committed snapshot is the document of the app router.
- [criterion:P-static] A static path wins over a `{param}` path that its router declares first.
- [criterion:L-limit] The 61st call of one principal in one minute gets 429 with `Retry-After`.

### Formal claim

`formal/b05-registry/Registry.tla` and `formal/b05-registry/Registry.cfg` model the boot admission of `buildRegistry`.
A door is exposed when its meta has `rest` or `mcp`.
Its scope is `none`, `known` or `unknown`, and its kind is a query, a mutation or a subscription.
`ExactAdmission` requires admission exactly when every exposed door has a known scope and is no subscription.
`NoUnscopedDoor` requires that an admitted registry holds no exposed door without a known scope.
The model bounds two doors, with every combination of exposure, scope class and kind.

It has no fairness claim. Idle steps permit a safe pause.
The model assumes a correct zod parse of the meta and a correct walk of the router.
The criteria `R-scope`, `R-stream` and `R-admit` are in the model.
The criteria `Q-query`, `O-document`, `P-static` and `L-limit` are not in the model.
Their implementation controls in `formal/b05-registry/spec-drift.json` hold them.

### Category composition

`buildRegistry` maps a tRPC router to the ordered `Door` list without I/O.
It throws one `Error` at boot when a check fails, and it returns no partial list.
`restInput` maps a `Door` and the `RestParts` of one request to a `RestInput` value without I/O.
`openApiDocument` and `mcpDescriptors` map the `Door` list to plain JSON without I/O.
The REST route calls these arrows in order: `restInput`, then the procedure on the ladder.
Equality is structural equality of `Door` lists, `RestInput` values and JSON documents.

These arrows compose through ordinary calls. No wrapper, composition operator, functor or monad is added.
The eight law entries do not apply, as `.astack/proof.json` records.
`apps/api/src/api/registry.test.ts` is the typed witness of `buildRegistry`.
`apps/api/src/api/translate.test.ts` is the typed witness of `restInput`, `openApiDocument` and `mcpDescriptors`.
The procedure call, the rate limit and the HTTP answer are effects outside these pure arrows.

### Implementation correspondence

`Build` corresponds to `buildRegistry` in `apps/api/src/api/registry.ts`.
The `exposed` value is the `rest` or `mcp` field of the meta that `DOOR_META` parses.
The `scope` value is the `scope` field: absent, a member of `SCOPES`, or a refused value.
The `kind` value is the procedure type that tRPC records.
`admitted` is a returned `Door` list, and a refusal is the thrown `Error`.

`buildRegistry` also refuses an MCP tool with no REST twin, and a tool whose `destructiveHint` and `confirm` differ.
It refuses a tool name that its path does not give, and a path parameter that its input lacks.
It refuses a path that names one parameter twice, and two paths that differ only in parameter names.
It refuses an input that is not an object, and a second door on one route.
It refuses a query with a `.write` scope and a mutation with a `.read` scope (ADR 0006 D5).
It refuses a meta that fails `DOOR_META` on any procedure, exposed or not, such as an unknown scope.
The model leaves out those refusals. `apps/api/src/api/registry.test.ts` holds each one.
`createApp` calls `buildRegistry` once, at boot, before it mounts `/v1`.

### Verification

Run the controls of `formal/b05-registry/spec-drift.json` through `bun run test` on a lane stack.
The registry and translate controls ran red first, with stub functions, and then green.
The `P-static` control reds when `v1Routes` drops the static-first order.
The `O-snapshot` control reds when the app router gets a door and the snapshot does not change.
The named model mutation changes `Build` to admit every router and must violate `ExactAdmission`.
The restored model must pass again with equal state counts.

The model proves finite boot validation safety only.
Local runs do not prove hosted CI, a clean review stop, readiness, Shipping or merge authority.
