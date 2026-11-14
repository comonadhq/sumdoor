# B05/S2b onboarding gate proof contract

ADR 0010 D4 ratifies an engineering proposal when its documentation reaches main.
ADR 0006 D1, D4 and D7 are on main at the fixed base `94a5b53e1c51b10031ee907163d98af6f900f4cd` and govern this candidate.
DZ-77 gives the onboarding rule. ADR 0006 stays Proposed, and ADR 0010 stays Accepted.

This candidate adds its explanation to the proof notes under ADR 0010 D4.
In ADR 0006 it changes only the value of the Landed header.
Source: the B05 Procedure ladder, Scopes + Portal-only and `profile.get` / `profile.update` contract rows, and the S2b Gate line.

## Obligations

- [criterion:O-gate] A gated mutation of a User whose `onboarded_at` is null answers 409 `onboarding_incomplete` and writes nothing.
- [criterion:O-stamp] `profile.update` sets `onboarded_at` in the write after which the home country and the Base currency are both set, and never clears it.
- [criterion:P-read] `GET /v1/profile` with the seeded `pat-read` key answers the Goal object of its owner.
- [criterion:P-scope] A `profile.read` key on `PATCH /v1/profile` answers 403 `SCOPE_REQUIRED` with `requiredScope: profile.write`.
- [criterion:P-locked] `profile.update` refuses a new Base currency with 409 `base_currency_locked` once the Space has an Account.
- [criterion:P-options] `profile.options` answers the same object on tRPC and REST, and leaves out `XXX`.
- [criterion:V-reason] `permissions:verify` names a Portal-only row without a reason.
- [criterion:H-hydrate] The dashboard renders `profile.get` on the server, and the browser makes no `profile.get` request.

### Formal claim

`formal/b05-onboarding/Onboarding.tla` and `formal/b05-onboarding/Onboarding.cfg` model the onboarding state of one User.
`home` and `base` hold whether the Space has a home country and a Base currency. `onboarded` holds whether `onboarded_at` is set.
`Update` is one `profile.update` call, which can set either fact. `Gated` is one gated mutation.

`StampedExactly` requires `onboarded` exactly when both facts are set.
`GateExact` requires that the rung admits a gated mutation only after onboarding and refuses it only before.
`ever` records whether `onboarded` was ever true. `NeverCleared` requires that `onboarded` stays true once `ever` is true.
The model covers every order of updates, because each `Update` can set any subset of the two facts.

It has no fairness claim. Idle steps permit a safe pause.
The model assumes that `profile.update` is the only writer of the two facts and of `onboarded_at`.

B12's `ledger.recompute_base` changes the Base currency later and keeps both facts set.
The criteria `O-gate` and `O-stamp` are in the model.
The criteria `P-read`, `P-scope`, `P-locked`, `P-options`, `V-reason` and `H-hydrate` are not in the model.
Their implementation controls in `formal/b05-onboarding/spec-drift.json` hold them.

### Category composition

`portalOnlyProblems` maps the `PortalOnlyRow` list to ordered problem strings without I/O.
`stampOnboarded` is the one SQL statement that sets `onboarded_at` when both facts are set.
`requireOnboarded` reads `onboarded_at` in the rung's transaction and throws the 409 Door error.
`readProfile`, `updateProfile` and `readProfileOptions` read and write in the rung's transaction.
The Door calls them in order: the rung, `requireOnboarded` for a gated mutation, then the service.
Equality is structural equality of problem lists and of profile objects.

These arrows compose through ordinary calls. No wrapper, composition operator, functor or monad is added.
The eight law entries do not apply, as `.astack/proof.json` records.
`packages/permissions/src/verify.test.ts` is the typed witness of `portalOnlyProblems`.
`apps/api/src/__tests__/profile.test.ts` is the typed witness of the profile service and the gate.
The transaction, the HTTP answer and the server render are effects outside the pure arrow.

### Implementation correspondence

`Update` corresponds to `updateProfile` in `apps/api/src/services/access/profile.ts`.
Its `home` and `base` writes are `spaces.home_country` and `spaces.base_currency`.
Its `onboarded` write is `stampOnboarded`, in the same transaction as the update.
`Gated` corresponds to `requireOnboarded` in `apps/api/src/trpc/init.ts`.
It runs for each mutation of `spaceProcedure`, `rowScoped` and `privilegedProcedure` whose meta has no `preOnboarding: true`.
`admitted` is a call of the Door, and `refused` is the 409 `CONFLICT` body with `reason: onboarding_incomplete`.

The service also refuses an unknown home country and an unknown Base currency with 400.
It refuses `XXX` and a changed Base currency after the first Account, which the model leaves out.

### Verification

Run the controls of `formal/b05-onboarding/spec-drift.json` through `bun run test` on a lane stack.
Run the `H-hydrate` control through Playwright on the same lane stack.
Each control ran red first, before its implementation.
The named model mutation admits every gated mutation and must violate `GateExact`.
The restored model must pass again with equal state counts.

The model proves finite onboarding safety only.
Local runs do not prove hosted CI, a clean review stop, readiness, Shipping or merge authority.
