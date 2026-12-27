# S0 #621 contract: runtime package imports stay in dependencies or peerDependencies

- `[criterion:S621-REAL-REPO]` Every runtime source file under `apps/*/src` and `packages/*/src` imports only `dependencies` or `peerDependencies`, and `@sumdoor/i18n` lists `zod` in `dependencies` (`AdmittedRuntimeImportDeclared`).
- `[criterion:S621-REJECT-DEV-ONLY]` The gate rejects static, side-effect, dynamic, re-export, subpath, scoped, and `require()` runtime imports from `devDependencies` (`DevOnlyRuntimeImportNeverAdmitted`).
- `[criterion:S621-REJECT-UNDECLARED]` The check rejects undeclared runtime imports, including `fumadocs-mdx:collections` outside `apps/docs` (`UndeclaredRuntimeImportNeverAdmitted`).
- `[criterion:S621-ALLOW-NON-RUNTIME]` The gate admits type-only imports, test and story files, `peerDependencies`, relative paths, `@/`, built-ins, and `fumadocs-mdx:collections` in `apps/docs` (`AdmittedRuntimeImportDeclared`).
- `[criterion:S621-FAIL-CLOSED]` The gate fails closed on syntax errors and malformed manifests, and enforces the same rules on disk (`ParseFailureNeverAdmitted`).
