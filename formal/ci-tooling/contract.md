# S0 — Single-pass Biome lint with full rule and nested-config parity

- [criterion:CI-TOOL-SINGLE-PASS] Root `package.json` `lint` runs single-pass `biome check --error-on-warnings .` instead of multi-process `turbo lint`, while every package `lint` script stays Biome-only so zero rules are skipped.
- [criterion:CI-TOOL-STRICT-WARNINGS] Root `lint` denies warnings (`--error-on-warnings`) and preserves `noNonNullAssertion`, `noExplicitAny`, `noTsIgnore`, `organizeImports`, and `tailwindDirectives`.
- [criterion:CI-TOOL-PARITY] Single-pass root Biome enforces nested `apps/jobs/biome.json` (`root: false`, `extends: "//"`, `suspicious.noConsole: "error"`), proven by a live sandbox control.
