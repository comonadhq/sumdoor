# B03 S1 proof contract

The spine owns the gate run and the programme document checks.
ADR 0010 D7 governs document validation. ADR 0010 D6 governs preservation.
The existing adoption correspondence remains historical and applies only to adoption.

## Finite obligations

- [criterion:B03-order] Every ordinary leg runs in declared order, including after an exit failure.
- [criterion:B03-signal] A signal records failure and skips each later leg.
- [criterion:B03-clause] Each partial landing clause needs its own decision citation.
- [criterion:B03-inverse] Dependency mirrors use the canonical qualified scheduling relation.
- [criterion:B03-domain] Document corrections preserve Transaction status identifiers and recorded decisions.
- [criterion:B03-route] pgTAP uses the selected rendered lane or the CI default and refuses unsafe local fallback.

## Objects and arrows

`parseLegs` maps CLI strings to legs or diagnostics before effects start.
`run` maps a command to an asynchronous `Outcome` after its shell process completes.
`main` folds ordered outcomes into printed results and an exit code.
The effects occur in this order: spawn, await, print result, then continue or skip.
`checkHeaders` maps `Docs` to ordered diagnostics through each parsed landing clause.
`parseDependsOn` maps a dependency cell and listed sessions to canonical `Edge` values.
`checkDepsSymmetry` consumes those edges to compare both inverse mirrors.
`prose` masks fenced examples and inline identifiers before prose checks.
Structural readers retain inline identifiers while masking fences.
These real functions compose through ordinary calls. No custom composition operator is introduced.

The pure subgraph uses structural equality of strings, edge arrays, and ordered diagnostics.
The shell boundary also observes output order, exit category, inherited streams, and signals.
It does not claim equality of timing measurements.
Pure function composition obeys identity and associativity without changing evaluation order.
No custom combine, functor, or monad implementation is added or claimed.
Existing tests are typed witnesses and separate executable controls, not a model refinement theorem.

## Abstraction and limits

The hidden rules are ordered failure accumulation, independent clause validation, and canonical dependency inversion.
Callers must supply the declared leg order, real document structure, and the selected stack identity.
Deleting these rules permits conditional gates, borrowed citations, or inconsistent mirrors.
Duplicated dependency regexes were rejected because they disagree with the scheduling parser.
Stopping on an ordinary failure was rejected because it hides later gate failures.

`B03.tla` bounds three ordered legs with pass, exit, or signal outcomes.
It explores two independently valid or invalid clauses and four possible dependency pairs.
It explores CI default, selected lane, missing lane, and mismatched project routing.
`RunLeg` appends the next result. `Finish` computes success from all results.
`CheckClause` validates each clause independently. `InvertEdge` builds reversed canonical edges incrementally.
`PreserveDocs` retains selected domain data and the imported main snapshot.
`RoutePgTAP` represents validated configuration cases, not TOML or environment parsing.
There are no project module dependencies and no fairness assumptions.
Idle steps permit a safe pause. No eventual completion is claimed.

The negative control changes `Finish` to accept ordinary exit failures.
It must violate `FailureIsRed`, with a counterexample, before the restored model passes.
The model does not execute Bash, Markdown parsers, filesystem reads, TOML, PostgreSQL, or GitHub.
The clause validity inputs abstract parsed citation presence, not external gate success flags.
The dependency input is the relation returned by the canonical parser, not an independent inverse oracle.
Domain preservation covers the selected identifiers, decision rows, primary dependencies, and existing proof installation files.
The external preparation checks compare imported files and primary data against immutable commits.
The matrix connects separate implementation controls, including planted invalid inputs.
Model state counts prove only these finite transition obligations.

## Path relations

`scope.json` gives each live changed path its changed-contract or preservation relation.
Source and tests implement the named finite obligations.
Other document corrections preserve named data while the independent document gates validate their structure.
Incoming main installation files retain their adopted bytes, except this candidate manifest and the explanatory ADR correspondence.
The temporary preparation base is the prior ancestor until the pending merge commits.
The delivered manifest then selects immutable main `249c82d17a3dd2cbf4870a4db6d295cee3bdd145`.
