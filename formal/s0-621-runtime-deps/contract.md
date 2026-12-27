# S0 #621 contract: runtime package imports stay in dependencies or peerDependencies

- `[criterion:S621-REAL-REPO]` Every runtime source file under `apps/*/src` and `packages/*/src` imports only `dependencies` or `peerDependencies`, and `@sumdoor/i18n` lists `zod` in `dependencies` (`AdmittedRuntimeImportDeclared`).
- `[criterion:S621-REJECT-DEV-ONLY]` The gate rejects static, side-effect, dynamic, re-export, subpath, scoped, `const`-bound, template-subpath, `require()`, `import.meta.require()`, and CommonJS `.cjs` or `.cts` runtime imports from `devDependencies` (`DevOnlyRuntimeImportNeverAdmitted`).
  The same rule applies to a parameter default and to a variable that starts as a `createRequire(...)`, `require` or `import.meta.require` loader.
  The gate does not follow a loader through a later assignment, an object property, an array, a class field or a function argument.
- `[criterion:S621-REJECT-UNDECLARED]` The check rejects undeclared runtime imports, unconfigured alias prefixes, and `fumadocs-mdx:collections` outside `apps/docs` (`UndeclaredRuntimeImportNeverAdmitted`).
  A dynamic prefix such as `buffer/` names an external package. For a dynamic prefix, only `node:` and `bun:` name built-ins.
  A child `paths` value replaces the parent value, and the disk scan rejects each alias that TypeScript drops.
- `[criterion:S621-REJECT-DYNAMIC]` The gate rejects dynamic `import()`, `require()`, and `import.meta.require()` calls when the specifier does not resolve statically (`UnresolvableDynamicImportNeverAdmitted`).
- `[criterion:S621-ALLOW-NON-RUNTIME]` The gate admits type-only imports, test files, `peerDependencies`, relative paths, `tsconfig.json` `paths` aliases, built-ins, shadowed loader calls, and `apps/docs` virtual collections (`AdmittedRuntimeImportDeclared`).
  The aliases come from the workspace `tsconfig.json` or its `extends` chain.
  The gate ignores an alias that starts with `*` or that has a `node_modules` target.
- `[criterion:S621-FAIL-CLOSED]` The gate fails closed on syntax errors, missing workspace manifests, and malformed manifests, and enforces the same rules on disk (`ParseFailureNeverAdmitted`).
