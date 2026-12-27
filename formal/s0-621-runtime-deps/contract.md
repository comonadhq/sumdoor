# S0 #621 contract: runtime package imports stay in dependencies or peerDependencies

- `[criterion:S621-REAL-REPO]` Every runtime source file under `apps/*/src` and `packages/*/src` imports only `dependencies` or `peerDependencies`, and `@sumdoor/i18n` lists `zod` in `dependencies` (`AdmittedRuntimeImportDeclared`).
- `[criterion:S621-REJECT-DEV-ONLY]` The gate rejects static, side-effect, dynamic, re-export, subpath, scoped, `const`-bound, template-subpath, `require()`, `import.meta.require()`, and CommonJS `.cjs` or `.cts` runtime imports from `devDependencies` (`DevOnlyRuntimeImportNeverAdmitted`).
- `[criterion:S621-REJECT-UNDECLARED]` The check rejects undeclared runtime imports, unconfigured alias prefixes, and `fumadocs-mdx:collections` outside `apps/docs` (`UndeclaredRuntimeImportNeverAdmitted`).
- `[criterion:S621-REJECT-DYNAMIC]` The gate rejects dynamic `import()`, `require()`, and `import.meta.require()` calls when the specifier does not resolve statically (`UnresolvableDynamicImportNeverAdmitted`).
- `[criterion:S621-ALLOW-NON-RUNTIME]` The gate admits type-only imports, test files, `peerDependencies`, relative paths, `tsconfig.json` `paths` aliases, built-ins, shadowed `require` calls, and `apps/docs` virtual collections (`AdmittedRuntimeImportDeclared`).
- `[criterion:S621-FAIL-CLOSED]` The gate fails closed on syntax errors, missing workspace manifests, and malformed manifests, and enforces the same rules on disk (`ParseFailureNeverAdmitted`).
