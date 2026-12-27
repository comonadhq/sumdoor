# Database imports in API services

Issue #551 extends the import rule in `docs/product/domain/context-map.md` §5.
ADR 0027 D3 requires proof for this gate.

- [criterion:S551-MAP] Each schema table and query module has one owner. The gate reports a missing owner before a service uses the export.
- [criterion:S551-IMPORTS] A service cannot import a table or query module of another context. This rule includes type imports, aliases and exports. A namespace must identify the export. The gate follows scopes, assignments, file URLs and links. It refuses indirect loaders and keeps database test helpers in test fixtures.
- [criterion:S551-CONTRACT] A service can import its own tables and queries. It can read currencies and use the shared query handle. It can import the published read contracts and events of another context. Platform reads keep the role of the caller. Only the service role can read the client authorisation from the audit table.
- [criterion:S551-SPACE] Notifications asks Access for the owner of a Space. Access uses the transaction of the caller. A Space that the caller cannot see gives no owner.

The model compares two contexts. It covers direct imports, shared reads, missing owners and service imports.
In the negative case, a service can read across contexts directly. TLC must report a violation of `ForeignReadsRefused`.
The tests check the parser, the full set of exports, the service files and row visibility.
