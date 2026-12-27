import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AppRouter } from "@sumdoor/api/trpc";

import { inspectMutations } from "./after-mutation-gate";
import { isRuntimeSourceFile, REPO_ROOT } from "./runtime-deps";

const file = "trpc/routers/example.ts";
const imports = `
  import { router, spaceProcedure, rowScoped } from "../init";
  import { afterMutation } from "../../api/after-mutation";
`;

test.each([
  ["Space write", "spaceProcedure", "ctx.db.update(table)"],
  ["row write", "rowScoped(schema, spaceOf).input(patch)", "({ ok: true })"],
  ["alias", "write.meta(meta).output(result)", "({ ok: true })"],
  ["factory", "confirmed().use(auth)", "({ ok: true })"],
  ["wrapper", "withAuth(spaceProcedure)", "({ ok: true })"],
  [
    "comment and string",
    "spaceProcedure",
    '{ /* afterMutation(ctx, []) */ return "afterMutation(ctx, [])" }',
  ],
  ["helper without a call", "spaceProcedure", "save(ctx)"],
  ["unused callback", "spaceProcedure", "{ const unused = () => afterMutation(ctx, []); }"],
  ["after return", "spaceProcedure", "{ return true; afterMutation(ctx, []); }"],
  ["dead branch", "spaceProcedure", "{ if (false) afterMutation(ctx, []); }"],
  ["dead loop", "spaceProcedure", "{ while (false) afterMutation(ctx, []); }"],
  [
    "both branches exit",
    "spaceProcedure",
    "{ if (ok) return true; else throw refusal(); afterMutation(ctx, []); }",
  ],
  ["shadowed import", "spaceProcedure", "{ const afterMutation = () => {}; afterMutation(); }"],
])("reports the file and procedure for a missing call (%s)", (_, builder, body) => {
  const source = `${imports}
    const write = spaceProcedure.use(auth);
    const withAuth = (base) => base.use(auth);
    function confirmed() { return rowScoped(schema, spaceOf).meta(meta); }
    function save(ctx) { return ctx.db.update(table); }
    router({
      other: spaceProcedure.mutation(({ ctx }) => afterMutation(ctx, [])),
      change: ${builder}.mutation(({ ctx }) => ${body}),
    });
  `;
  expect(inspectMutations(file, source).violations).toEqual([`${file}:change`]);
});

function inspectHandler(body: string) {
  return inspectMutations(
    file,
    `${imports}
    import * as audit from "../../api/after-mutation";
    const noop = () => {};
    function saveAndAudit(ctx) {
      const result = save(ctx);
      afterMutation(ctx, result.events);
      return result.value;
    }
    function partial(ctx) {
      if (!ctx.valid) return;
      afterMutation(ctx, []);
    }
    router({ change: spaceProcedure.mutation(({ ctx }) => { ${body} }) });
  `,
  );
}

test.each([
  "let record = afterMutation; record = noop; record(ctx, []);",
  "let record = afterMutation; if (skip) record = noop; record(ctx, []);",
  "let finish = (ctx) => afterMutation(ctx, []); finish = noop; finish(ctx);",
  "let a = audit; a = { afterMutation: noop }; a.afterMutation(ctx, []);",
  "let record = afterMutation; [record] = [noop]; record(ctx, []);",
  "let record = afterMutation; ({ record } = { record: noop }); record(ctx, []);",
  "let record = afterMutation; ({ f: [record = noop] } = input); record(ctx, []);",
  "let record = afterMutation; record++; record(ctx, []);",
  "let record = afterMutation; for (record of [noop]) {} record(ctx, []);",
  "let record = afterMutation; function reset() { record = noop; } reset(); record(ctx, []);",
  "{ var afterMutation = noop; } afterMutation(ctx, []);",
  "for (var afterMutation = noop; false;) {} afterMutation(ctx, []);",
  "for (var afterMutation of [noop]) {} afterMutation(ctx, []);",
  "for (var afterMutation in input) {} afterMutation(ctx, []);",
  "if (skip) { var afterMutation = noop; } afterMutation(ctx, []);",
  "try {} finally { var afterMutation = noop; } afterMutation(ctx, []);",
  "switch (key) { default: var afterMutation = noop; } afterMutation(ctx, []);",
  "afterMutation(ctx, []); { var afterMutation = noop; }",
])("[control:S553-BINDING] rejects a changed or shadowed binding in %s", (body) => {
  expect(inspectHandler(body).violations).toEqual([`${file}:change`]);
});

test.each([
  "let record = afterMutation; { let record; record = noop; } record(ctx, []);",
  "let record = afterMutation; ({ record: other } = input); record(ctx, []);",
  "function f() { { var afterMutation = noop; } } afterMutation(ctx, []);",
  "for (let afterMutation of [noop]) {} afterMutation(ctx, []);",
  "let record = afterMutation; const change = () => { record = noop; let record; }; record(ctx, []);",
])("keeps the outer audit binding in %s", (body) => {
  expect(inspectHandler(body)).toEqual({ checked: [`${file}:change`], violations: [] });
});

const helper = "function record() { afterMutation(ctx, []); }";

test.each([
  ["after", `${helper} var record = noop; record();`],
  ["before", `var record = noop; ${helper} record();`],
  ["block", `${helper} { var record = noop; } record();`],
  ["if", `${helper} if (true) { var record = noop; } record();`],
  ["of", `${helper} for (var record of [noop]) {} record();`],
  ["in", `${helper} for (var record in { a: 1 }) {} record();`],
  ["finally", `${helper} try {} finally { var record = noop; } record();`],
  ["class", "class audit { static afterMutation() {} } audit.afterMutation(ctx, []);"],
  ["enum", "enum audit { afterMutation } audit.afterMutation(ctx, []);"],
  [
    "namespace",
    "namespace audit { export function afterMutation() {} } audit.afterMutation(ctx, []);",
  ],
  ["named", "class afterMutation {} afterMutation(ctx, []);"],
])("audit scope: %s", (_, body) => {
  expect(inspectHandler(body).violations).toEqual([`${file}:change`]);
});

test("audit scope: a nested function and a block keep their own declarations", () => {
  const body = `${helper} function other() { var record = noop; } { const record = noop; } record();`;
  expect(inspectHandler(body)).toEqual({ checked: [`${file}:change`], violations: [] });
});

test("audit scope: a named class expression hides the namespace only inside the class", () => {
  const source = `${imports}
    import * as audit from "../../api/after-mutation";
    const Api = class audit {
      static afterMutation() {}
      static r = router({ inside: spaceProcedure.mutation(({ ctx }) => audit.afterMutation(ctx, [])) });
    };
    router({ outside: spaceProcedure.mutation(({ ctx }) => audit.afterMutation(ctx, [])) });
  `;
  expect(inspectMutations(file, source)).toEqual({
    checked: [`${file}:inside`, `${file}:outside`],
    violations: [`${file}:inside`],
  });
});

test("audit scope: a block function can replace a helper in CommonJS", () => {
  const path = "trpc/routers/example.cjs";
  const source = `
    const { spaceProcedure } = require("../init");
    const { afterMutation } = require("../../api/after-mutation");
    router({ change: spaceProcedure.mutation(({ ctx }) => {
      ${helper}
      if (true) { function record() { noop(); } }
      record();
    }) });
  `;
  expect(inspectMutations(path, source).violations).toEqual([`${path}:change`]);
});

function inspectAsyncHandler(handler: string) {
  const source = `${imports}
    async function finish(ctx) { await save(ctx); afterMutation(ctx, []); }
    async function abort() { throw refusal(); }
    const record = async (ctx) => { await save(ctx); afterMutation(ctx, []); };
    const reject = async function () { throw refusal(); };
    function* generate(ctx) { afterMutation(ctx, []); }
    async function* stream(ctx) { afterMutation(ctx, []); }
    router({ change: spaceProcedure.mutation(${handler}) });
  `;
  return inspectMutations(file, source);
}

test.each([
  "async ({ ctx }) => { finish(ctx); return { ok: true }; }",
  "async () => { abort(); }",
  "async () => { await abort().catch(() => {}); }",
  "async () => { await Promise.allSettled([abort()]); }",
  "async () => { (async () => { throw refusal(); })(); }",
  "({ ctx }) => generate(ctx)",
  "({ ctx }) => stream(ctx)",
  "function* ({ ctx }) { afterMutation(ctx, []); }",
  "async function* ({ ctx }) { afterMutation(ctx, []); }",
  "async ({ ctx }) => { record(ctx); }",
  "async () => { await reject().then(ok, ignore); }",
  "async () => { try { await abort(); } catch {} }",
  "async () => { const forward = () => abort(); forward(); }",
  "({ ctx }) => (function* () { afterMutation(ctx, []); })()",
])("[control:S553-ASYNC] rejects a detached or idle helper in %s", (handler) => {
  expect(inspectAsyncHandler(handler).violations).toEqual([`${file}:change`]);
});

test.each([
  "async ({ ctx }) => { await finish(ctx); return true; }",
  "async ({ ctx }) => { return record(ctx); }",
  "({ ctx }) => finish(ctx)",
  "async () => { await abort(); }",
  "() => { return reject(); }",
  "async ({ ctx }) => { await (async () => afterMutation(ctx, []))(); }",
  "async () => { try { await abort(); } catch (error) { throw error; } }",
])("accepts an awaited or returned helper in %s", (handler) => {
  expect(inspectAsyncHandler(handler)).toEqual({ checked: [`${file}:change`], violations: [] });
});

test.each([
  ["choice", "return ok ? finish(ctx) : record(ctx);"],
  ["sequence", "return (1, finish(ctx));"],
  ["await", "await (ok ? finish(ctx) : (1, record(ctx)));"],
])("observed: %s", (_, body) => {
  expect(inspectAsyncHandler(`async ({ ctx }) => { ${body} }`)).toEqual({
    checked: [`${file}:change`],
    violations: [],
  });
});

test.each([
  "return (finish(ctx), true);",
  "return ok ? finish(ctx) : true;",
  "ok ? finish(ctx) : record(ctx);",
  "return finish(ctx) ? true : false;",
])("observed: reject a detached call in %s", (body) => {
  expect(inspectAsyncHandler(`async ({ ctx }) => { ${body} }`).violations).toEqual([
    `${file}:change`,
  ]);
});

test.each([
  "if (ok) { save(ctx); return true; } afterMutation(ctx, []);",
  "if (ok) return; else afterMutation(ctx, []);",
  "if (ok) afterMutation(ctx, []); else return;",
  "if (!false) return; afterMutation(ctx, []);",
  "{ if (ok) return; } afterMutation(ctx, []);",
  "for (let i = 0; i < n; i++) { if (ok) return; } afterMutation(ctx, []);",
  "while (ok) return; afterMutation(ctx, []);",
  "do { if (ok) return; } while (ok); afterMutation(ctx, []);",
  "for (const key in ctx) return; afterMutation(ctx, []);",
  "for (const row of rows) return; afterMutation(ctx, []);",
  "try { return save(ctx); } catch { throw refusal(); } afterMutation(ctx, []);",
  "try { saveAndAudit(ctx); } catch { return; } afterMutation(ctx, []);",
  "try { save(ctx); } finally { if (ok) return; } afterMutation(ctx, []);",
  "switch (kind) { case 1: return; default: break; } afterMutation(ctx, []);",
  "switch (kind) { case 1: afterMutation(ctx, []); break; }",
  "switch (kind) { case 1: break; default: afterMutation(ctx, []); }",
  "return partial(ctx);",
  "ok && saveAndAudit(ctx);",
  "ok || saveAndAudit(ctx);",
  "ok ?? saveAndAudit(ctx);",
  "ok &&= saveAndAudit(ctx);",
  "ok ||= saveAndAudit(ctx);",
  "ok ??= saveAndAudit(ctx);",
])("[control:S553-RETURN] rejects a normal path without a call in %s", (body) => {
  expect(inspectHandler(body).violations).toEqual([`${file}:change`]);
});

const preview = "if (ctx.dryRun) return { ...ctx.save.before, runId: null };";

test("dry run: a handler can return a preview before the first write", () => {
  expect(inspectHandler(`${preview} saveAndAudit(ctx);`)).toEqual({
    checked: [`${file}:change`],
    violations: [],
  });
});

test.each([
  ["prior write", `save(ctx); ${preview} saveAndAudit(ctx);`],
  ["call", "if (ctx.dryRun) return { value: save(ctx) }; saveAndAudit(ctx);"],
  ["spread", "if (ctx.dryRun) return { ...save(ctx) }; saveAndAudit(ctx);"],
  ["key", "if (ctx.dryRun) return { [save(ctx)]: null }; saveAndAudit(ctx);"],
  ["other flag", "if (ctx.valid) return { ...ctx.save.before }; saveAndAudit(ctx);"],
  ["no audit", `${preview} return save(ctx);`],
  [
    "helper",
    `function finish({ ctx }) { ${preview} saveAndAudit(ctx); } save(ctx); finish({ ctx });`,
  ],
])("dry run: reject %s", (_, body) => {
  expect(inspectHandler(body).violations).toEqual([`${file}:change`]);
});

test("dry run: a parameter can write before the guard", () => {
  const handler = `({ ctx, value = save(ctx) }) => { ${preview} afterMutation(ctx, []); }`;
  expect(inspectAsyncHandler(handler).violations).toEqual([`${file}:change`]);
});

const failedWrite = "try { save(ctx); throw refusal(); }";

test.each([
  ["break", `do { ${failedWrite} finally { break; } } while (false);`],
  ["continue", `do { ${failedWrite} finally { continue; } } while (false);`],
  ["switch", `switch (kind) { default: ${failedWrite} finally { break; } }`],
  ["conditional", `switch (kind) { default: ${failedWrite} finally { if (ok) break; } }`],
  ["labelled break", `outer: do { ${failedWrite} finally { break outer; } } while (false);`],
  ["labelled continue", `outer: do { ${failedWrite} finally { continue outer; } } while (false);`],
])("finally: %s can suppress a throw", (_, body) => {
  expect(inspectHandler(body).violations).toEqual([`${file}:change`]);
});

test.each(["break", "continue"])("finally: %s reaches an audit call after the loop", (jump) => {
  const body = `do { ${failedWrite} finally { ${jump}; } } while (false); afterMutation(ctx, []);`;
  expect(inspectHandler(body)).toEqual({ checked: [`${file}:change`], violations: [] });
});

test.each([
  "if (ok) throw refusal(); else afterMutation(ctx, []);",
  "if (ok) save(ctx); else throw refusal(); afterMutation(ctx, []);",
  "if (ok) afterMutation(ctx, []); else saveAndAudit(ctx);",
  "try { return saveAndAudit(ctx); } catch (error) { throw error; }",
  "try { saveAndAudit(ctx); } catch { afterMutation(ctx, []); }",
  "try { return save(ctx); } finally { afterMutation(ctx, []); }",
  "switch (kind) { case 1: saveAndAudit(ctx); break; default: throw refusal(); }",
  "switch (kind) { case 1: case 2: return saveAndAudit(ctx); default: afterMutation(ctx, []); }",
  "let res; res = saveAndAudit(ctx); return res;",
])("[control:S553-RECORD] accepts a call on each normal path in %s", (body) => {
  expect(inspectHandler(body)).toEqual({ checked: [`${file}:change`], violations: [] });
});

test.each([
  "maybeFn?.(afterMutation(ctx, []));",
  "obj?.method(afterMutation(ctx, []));",
  "obj?.[afterMutation(ctx, [])];",
  "afterMutation?.(ctx, []);",
  "const { value = afterMutation(ctx, []) } = input;",
  "const [value = afterMutation(ctx, [])] = input;",
  "({ value = afterMutation(ctx, []) } = input);",
  "const save = (x = afterMutation(ctx, [])) => x; save(input);",
])("[control:S553-CONDITIONAL] rejects a call that can be skipped in %s", (body) => {
  expect(inspectHandler(body).violations).toEqual([`${file}:change`]);
});

test.each([
  "spaceProcedure!",
  "(spaceProcedure as Builder)",
  "(spaceProcedure satisfies Builder)",
  "make(strict)",
  "choose(kind)",
  "attempt()",
  "block()",
])("[control:S553-BUILDER] follows the Space builder in %s", (builder) => {
  const source = `${imports}
    function make(strict: boolean) {
      if (strict) return spaceProcedure.input(A);
      else return spaceProcedure.input(B);
    }
    function choose(kind) {
      switch (kind) { case 1: return rowScoped(schema, spaceOf); default: throw refusal(); }
    }
    function attempt() { try { return spaceProcedure; } catch { throw refusal(); } }
    function block() { { return spaceProcedure; } }
    function unrelated() {
      function nested() { return spaceProcedure; }
      return publicProcedure;
    }
    router({
      other: unrelated().mutation(() => true),
      change: ${builder}.mutation(() => true),
    });
  `;
  const door = `${file}:change`;
  expect(inspectMutations(file, source)).toEqual({ checked: [door], violations: [door] });
});

function inspectCallee(setup: string, callee: string) {
  const source = `${imports}
    import * as init from "../init";
    ${setup}
    router({ change: ${callee}(({ ctx }) => save(ctx)) });
  `;
  return inspectMutations(file, source);
}

test.each([
  [
    "input",
    "let write = spaceProcedure; if (strict) write = write.input(schema);",
    "write.mutation",
  ],
  ["use", "let write = spaceProcedure; write = write.use(auth);", "write.mutation"],
  ["late", "let write; write = spaceProcedure;", "write.mutation"],
  [
    "branch",
    "let write = publicProcedure; if (isSpace) write = rowScoped(schema, spaceOf);",
    "write.mutation",
  ],
  ["method", "let m = spaceProcedure.mutation; m = spaceProcedure.input(s).mutation;", "m"],
  ["var", "var write = spaceProcedure; var write = write.use(auth);", "write.mutation"],
  ["property", "const p = { sp: publicProcedure }; p.sp = spaceProcedure;", "p.sp.mutation"],
  ["first", "let write = spaceProcedure; write = publicProcedure;", "write.mutation"],
  ["alias", "const p = {}; const q = p; q.sp = spaceProcedure;", "p.sp.mutation"],
  ["pattern", "let sp; ({ spaceProcedure: sp } = init);", "sp.mutation"],
])("builder write: %s", (_, setup, callee) => {
  const door = `${file}:change`;
  expect(inspectCallee(setup, callee)).toEqual({ checked: [door], violations: [door] });
});

test("builder write: ignores other bindings and cycles without a Space builder", () => {
  const setup = `
    let write = publicProcedure;
    write = write.use(auth);
    const p = { sp: write };
    p.other = spaceProcedure;
    { let p = {}; p.sp = spaceProcedure; }
  `;
  expect(inspectCallee(setup, "p.sp.mutation")).toEqual({ checked: [], violations: [] });
});

test("builder write: a helper writes through a property set later", () => {
  const setup = `
    const a = {};
    function attach() { a.inner.sp = spaceProcedure; }
    a.inner = {};
    attach();
  `;
  const door = `${file}:change`;
  expect(inspectCallee(setup, "a.inner.sp.mutation")).toEqual({
    checked: [door],
    violations: [door],
  });
});

test.each([
  ["", "(spaceProcedure.mutation)"],
  ["", "spaceProcedure.mutation!"],
  ["", "(spaceProcedure.mutation as typeof spaceProcedure.mutation)"],
  ["", 'spaceProcedure["mutation"]'],
  ["", "spaceProcedure[`mutation`]"],
  ["const m = spaceProcedure.mutation;", "m"],
  ["const { mutation } = spaceProcedure;", "mutation"],
  ["const { spaceProcedure: sp } = init;", "sp.mutation"],
  ["const p = { sp: spaceProcedure };", "p.sp.mutation"],
  ["const p = fallback ?? spaceProcedure;", "p.mutation"],
  ["const { spaceProcedure: sp } = { spaceProcedure };", "sp.mutation"],
  ["const { mutation: write } = rowScoped(schema, spaceOf);", "write"],
  ["const p = { [`sp`]: init['spaceProcedure'] };", 'p["sp"].mutation'],
  ["const p = init[`spaceProcedure`] || fallback;", "p.input(schema).mutation"],
])("[control:S553-CALLEE] follows the mutation in %s %s", (setup, callee) => {
  const door = `${file}:change`;
  expect(inspectCallee(setup, callee)).toEqual({ checked: [door], violations: [door] });
});

test.each([
  ["parens", "", 'spaceProcedure[("mutation")]'],
  ["const", "", 'spaceProcedure["mutation" as const]'],
  ["satisfies", "", 'spaceProcedure["mutation" satisfies string]'],
  ["template", "", "spaceProcedure[(`mutation`)]"],
  ["pattern", 'const { [("mutation")]: m } = spaceProcedure;', "m"],
  ["object", 'const p = { [("sp")]: spaceProcedure };', 'p[("sp")].mutation'],
  ["logical", "const m = fallback ?? spaceProcedure.mutation;", "m"],
  ["choice", "const m = cond ? spaceProcedure.mutation : publicProcedure.mutation;", "m"],
  ["sequence", "", "(0, spaceProcedure.mutation)"],
  ["builder", "const { spaceProcedure: sp = publicProcedure } = init;", "sp.mutation"],
  ["method", "const { mutation: m = noop } = spaceProcedure;", "m"],
  ["default", "const { m = spaceProcedure.mutation } = input;", "m"],
  ["factory", "const make = () => spaceProcedure.mutation;", "make()"],
  ["holder", "const make = () => ({ sp: spaceProcedure });", "make().sp.mutation"],
  ["block", "function make() { if (ok) return { m: spaceProcedure.mutation }; }", "make().m"],
  ["getter", "const p = { get sp() { return spaceProcedure; } };", "p.sp.mutation"],
  ["chain", "const p = spaceProcedure?.input(schema);", "p.mutation"],
  ["optional", "const m = spaceProcedure?.mutation;", "m"],
])("callee: %s", (_, setup, callee) => {
  const door = `${file}:change`;
  expect(inspectCallee(setup, callee)).toEqual({ checked: [door], violations: [door] });
});

test.each([
  ["assignment", "let write;", "(write = spaceProcedure).mutation"],
  ["chain", "let a, b; a = b = spaceProcedure;", "a.mutation"],
  ["method", "let m;", "(m = spaceProcedure.mutation)"],
  ["nullish", "let write;", "(write ??= spaceProcedure).mutation"],
  ["or", "let write = spaceProcedure;", "(write ||= publicProcedure).mutation"],
  ["and", "let write = publicProcedure;", "(write &&= spaceProcedure).mutation"],
  ["namespace", "const p = { ...init };", "p.spaceProcedure.mutation"],
  ["builder", "const p = { ...spaceProcedure };", "p.mutation"],
  ["spread", "const p = { sp: spaceProcedure, ...extra };", "p.sp.mutation"],
  ["key", "const p = { sp: spaceProcedure, [tag]: 1 };", "p.sp.mutation"],
  ["nested", "const p = { ...{ ...{ sp: spaceProcedure } } };", "p.sp.mutation"],
  ["array", "const [sp] = [spaceProcedure] as const;", "sp.mutation"],
  ["wrapped", "const [sp] = (([spaceProcedure] as const)!);", "sp.mutation"],
])("builder expression: %s", (_, setup, callee) => {
  const door = `${file}:change`;
  expect(inspectCallee(setup, callee)).toEqual({ checked: [door], violations: [door] });
});

test.each([
  [
    "override",
    "const p = { ...init, spaceProcedure: publicProcedure };",
    "p.spaceProcedure.mutation",
  ],
  ["unrelated", "const p = { ...{ other: spaceProcedure } };", "p.sp.mutation"],
  ["cycle", "let p = {}; p = { ...p };", "p.sp.mutation"],
])("builder expression: skip %s", (_, setup, callee) => {
  expect(inspectCallee(setup, callee)).toEqual({ checked: [], violations: [] });
});

test("callee: skip a discarded value and a nested return", () => {
  const setup = `
    const m = (spaceProcedure.mutation, publicProcedure.mutation);
    function make() {
      function nested() { return spaceProcedure.mutation; }
      return m;
    }
  `;
  expect(inspectCallee(setup, "make()")).toEqual({ checked: [], violations: [] });
});

test("callee: wrapped audit key", () => {
  expect(inspectHandler('audit[("afterMutation")](ctx, []);')).toEqual({
    checked: [`${file}:change`],
    violations: [],
  });
});

test.each([
  ["cjs", 'const init = require("../init");', 'const audit = require("../../api/after-mutation");'],
  [
    "js",
    'const init = require("../init.ts");',
    'const audit = require("../../api/after-mutation.ts");',
  ],
  ["cts", 'const init = require("../init");', 'const audit = require("../../api/after-mutation");'],
  [
    "ts",
    'import init = require("../init");',
    'import audit = require("../../api/after-mutation");',
  ],
])("require: %s", (ext, init, audit) => {
  const path = `trpc/routers/example.${ext}`;
  const source = `
    ${init}
    ${audit}
    const { router, spaceProcedure } = require("../init");
    const { afterMutation: record } = require("../../api/after-mutation");
    router({
      named: spaceProcedure.mutation(handler),
      missing: init.spaceProcedure.mutation(handler),
      recorded: init.rowScoped(schema, spaceOf).mutation(({ ctx }) => audit.afterMutation(ctx, [])),
      alias: spaceProcedure.mutation(({ ctx }) => record(ctx, [])),
    });
  `;
  expect(inspectMutations(path, source)).toEqual({
    checked: ["named", "missing", "recorded", "alias"].map((name) => `${path}:${name}`),
    violations: [`${path}:named`, `${path}:missing`],
  });
});

test("require: verify the audit module and binding", () => {
  const source = `${imports}
    const audit = require("../../api/after-mutation");
    const { afterMutation: other } = require("./fake/api/after-mutation");
    import wrong = require("pkg/api/after-mutation");
    const alias = audit;
    alias.afterMutation = noop;
    router({
      fake: spaceProcedure.mutation(({ ctx }) => other(ctx, [])),
      wrong: spaceProcedure.mutation(({ ctx }) => wrong.afterMutation(ctx, [])),
      write: spaceProcedure.mutation(({ ctx }) => audit.afterMutation(ctx, [])),
      shadow: spaceProcedure.mutation(({ ctx, require }) =>
        require("../../api/after-mutation").afterMutation(ctx, [])),
      dynamic: spaceProcedure.mutation(({ ctx }) => require(path).afterMutation(ctx, [])),
    });
  `;
  const doors = ["fake", "wrong", "write", "shadow", "dynamic"].map((name) => `${file}:${name}`);
  expect(inspectMutations(file, source)).toEqual({ checked: doors, violations: doors });
});

const auditModule = 'require("../../api/after-mutation")';

test.each([
  [
    "another call",
    `const mod = ${auditModule}; ${auditModule}.afterMutation = noop;`,
    "mod.afterMutation",
  ],
  [
    "destructuring",
    `${auditModule}.afterMutation = noop; const { afterMutation } = ${auditModule};`,
    "afterMutation",
  ],
  ["dynamic key", `const mod = ${auditModule}; mod[key] = noop;`, "mod.afterMutation"],
  [
    "helper",
    `const mod = ${auditModule};
     const holder = {};
     function corrupt() { holder.mod.afterMutation = noop; }
     holder.mod = mod;
     corrupt();`,
    "mod.afterMutation",
  ],
  [
    "dynamic alias",
    `const holder = { nested: { mod: ${auditModule} } };
     const alias = holder.nested;
     alias.mod[key] = noop;
     const { afterMutation } = require("../../api/after-mutation.js");`,
    "afterMutation",
  ],
])("cached exports: reject a write via %s", (_, setup, call) => {
  const source = `
    const { spaceProcedure } = require("../init");
    ${setup}
    router({ change: spaceProcedure.mutation(({ ctx }) => ${call}(ctx, [])) });
  `;
  expect(inspectMutations(file, source).violations).toEqual([`${file}:change`]);
});

test("cached exports: ignore writes to other modules and names", () => {
  const source = `${imports}
    require("./other")[key] = noop;
    ${auditModule}.other = noop;
    const mod = ${auditModule};
    router({ change: spaceProcedure.mutation(({ ctx }) => mod.afterMutation(ctx, [])) });
  `;
  expect(inspectMutations(file, source)).toEqual({ checked: [`${file}:change`], violations: [] });
});

test("require: skip unrelated builders", () => {
  const source = `
    const { spaceProcedure } = require("./fake/trpc/init");
    import init = require("pkg/trpc/init");
    router({
      named: spaceProcedure.mutation(handler),
      other: init.rowScoped(schema, spaceOf).mutation(handler),
    });
  `;
  expect(inspectMutations(file, source)).toEqual({ checked: [], violations: [] });
});

test("checks static audit keys against the import and skips other builders", () => {
  const source = `${imports}
    import * as audit from "../../api/after-mutation";
    import * as other from "./other";
    const { afterMutation: record } = audit;
    const { mutation: publish } = publicProcedure;
    const p = { read: publicProcedure, write: spaceProcedure };
    router({
      literal: spaceProcedure.mutation(({ ctx }) => audit["afterMutation"](ctx, [])),
      template: spaceProcedure.mutation(({ ctx }) => audit[\`afterMutation\`](ctx, [])),
      alias: spaceProcedure.mutation(({ ctx }) => record(ctx, [])),
      wrong: spaceProcedure.mutation(({ ctx }) => other["afterMutation"](ctx, [])),
      dynamic: spaceProcedure.mutation(({ ctx }) => audit[key](ctx, [])),
      open: p.read.mutation(handler),
      publish: publish(handler),
      read: spaceProcedure["query"](handler),
    });
  `;
  expect(inspectMutations(file, source)).toEqual({
    checked: ["literal", "template", "alias", "wrong", "dynamic"].map((name) => `${file}:${name}`),
    violations: [`${file}:wrong`, `${file}:dynamic`],
  });
});

test("accepts a refusal before the call and follows a local helper to the renamed import", () => {
  const source = `
    import { router, spaceProcedure as space, rowScoped } from "../init";
    import { afterMutation as record } from "../../api/after-mutation";
    const confirmed = () => space.use(auth);
    function finish(ctx, result) {
      if (!result.ok) throw refusal(result);
      record(ctx, result.events);
      return result.value;
    }
    const remove = ({ ctx }) => {
      if (ctx.valid) record(ctx, []);
      else throw refusal();
    };
    router({
      add: confirmed().input(schema).mutation(({ ctx }) => finish(ctx, save(ctx))),
      edit: rowScoped(schema, spaceOf).mutation(({ ctx }) => {
        if (!ctx.valid) throw refusal();
        record(ctx, []);
      }),
      remove: space.mutation(remove),
    });
  `;
  expect(inspectMutations(file, source)).toEqual({
    checked: [`${file}:add`, `${file}:edit`, `${file}:remove`],
    violations: [],
  });
});

test("skips queries and mutations on the other procedure rungs", () => {
  const source = `${imports}
    router({
      read: spaceProcedure.query(() => true),
      get: rowScoped(schema, spaceOf).query(() => true),
      start: publicProcedure.mutation(handler),
      auth: authenticatedProcedure.mutation(handler),
      privateWrite: privateProcedure.mutation(handler),
      key: privilegedProcedure.input(schema).mutation(handler),
      job: internalProcedure.mutation(handler),
      admin: superAdminProcedure(capability).meta(portalOnly).mutation(handler),
    });
  `;
  expect(inspectMutations(file, source)).toEqual({ checked: [], violations: [] });
});

test.each([
  ["import", 'import { spaceProcedure } from "../init.js";'],
  ["require", 'const { spaceProcedure } = require("../init.js");'],
])("module extension: %s the Space builder from init.js", (_, setup) => {
  const source = `${setup} router({ change: spaceProcedure.mutation(handler) });`;
  const door = `${file}:change`;
  expect(inspectMutations(file, source)).toEqual({ checked: [door], violations: [door] });
});

test.each([
  ["./fake/api/after-mutation", false],
  ["evil-pkg/api/after-mutation", false],
  ["../../api/after-mutation.ts", true],
  ["../../api/after-mutation.js", true],
  ["../../api/after-mutation.mjs", false],
  ["../../api/after-mutation.cjs", false],
  ["../../api/after-mutation.mts", false],
  ["../../api/after-mutation.cts", false],
])("[control:S553-IMPORT] resolves %s from the router", (specifier, valid) => {
  const source = `
    import { spaceProcedure } from "../init";
    import { afterMutation as record } from "${specifier}";
    import * as audit from "${specifier}";
    router({
      named: spaceProcedure.mutation(({ ctx }) => record(ctx, [])),
      namespaced: spaceProcedure.mutation(({ ctx }) => audit.afterMutation(ctx, [])),
    });
  `;
  const doors = [`${file}:named`, `${file}:namespaced`];
  expect(inspectMutations(file, source)).toEqual({
    checked: doors,
    violations: valid ? [] : doors,
  });
});

test("follows namespace imports for the builder and the audit call", () => {
  const source = `
    import * as init from "../init";
    import * as audit from "../../api/after-mutation";
    init.router({
      missing: init.spaceProcedure.mutation(() => true),
      recorded: init.rowScoped(schema, spaceOf).mutation(({ ctx }) => audit.afterMutation(ctx, [])),
    });
  `;
  expect(inspectMutations(file, source)).toEqual({
    checked: [`${file}:missing`, `${file}:recorded`],
    violations: [`${file}:missing`],
  });
});

function inspectRuntimeSources(root: string) {
  const checked: string[] = [];
  const violations: string[] = [];
  for (const file of new Bun.Glob("**/*").scanSync(root)) {
    if (!isRuntimeSourceFile(`apps/api/src/${file}`)) continue;
    const result = inspectMutations(file, readFileSync(join(root, file), "utf8"));
    checked.push(...result.checked);
    violations.push(...result.violations);
  }
  return { checked, violations };
}

test("[control:S553-FILES] scans runtime extensions and skips test and declaration files", () => {
  const root = mkdtempSync(join(tmpdir(), "sumdoor-audit-"));
  try {
    const extensions = ["ts", "mts", "cts", "tsx", "js", "jsx", "mjs", "cjs"];
    for (const ext of [...extensions, "test.ts", "d.ts", "txt"]) {
      writeFileSync(join(root, `router.${ext}`), "const write = spaceProcedure.mutation(handler);");
    }
    const { checked, violations } = inspectRuntimeSources(root);
    const doors = extensions.map((ext) => `router.${ext}:write`).sort();
    expect(checked.sort()).toEqual(doors);
    expect(violations.sort()).toEqual(doors);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("[control:S553-REAL] every Space mutation Door calls afterMutation", () => {
  const { checked, violations } = inspectRuntimeSources(join(REPO_ROOT, "apps/api/src"));
  const controls = {
    accounts: ["createManual", "update", "setValuation"],
    categories: ["create", "update", "delete"],
    profile: ["update"],
    wallets: ["upsert"],
  } satisfies { [K in keyof AppRouter]?: (keyof AppRouter[K])[] };
  for (const [router, names] of Object.entries(controls)) {
    for (const name of names) expect(checked).toContain(`trpc/routers/${router}.ts:${name}`);
  }
  expect(violations).toEqual([]);
});

test("[control:S553-PARSE] refuses malformed router source", () => {
  expect(() => inspectMutations("broken.ts", "const broken = ;")).toThrow("broken.ts");
});
