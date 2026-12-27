# Audit calls on Space mutation Doors

DS-281 requires a Space mutation to call `afterMutation` before a normal return.
A throw rolls back the transaction. A return can commit a write even when it has no value.

- [criterion:S553-SCAN] The gate reads the JavaScript and TypeScript files that the API runs. It reports the file and procedure for each Space mutation without an audit call. It follows local builders, aliases and static property names. It refuses malformed source.
- [criterion:S553-PATHS] Each path to a normal return or the end of a handler must record the mutation. A later call covers only paths that reach it. A call in `finally` also covers a return from `try`. An async helper counts only if the handler awaits it directly or returns its promise. A generator call does not run its body.
- [criterion:S553-CALL] The call must reach the export from `api/after-mutation` through a relative import. An optional call or a default value can skip the call. The gate rejects an alias with a write to its binding. A `var` declaration can hide the import throughout a function.
- [criterion:S553-CI] The unit pool includes this gate on each pull request. CI selects the gate for a new router in any runtime source file, even if no file imports the router.

The model compares two paths through a Space mutation. It tests the decision against each path separately.
The tests cover the parser, file scan, local helpers and test selection.
