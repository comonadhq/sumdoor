import { expect, test } from "bun:test";
import { join } from "node:path";

const AMBIENT =
  /\b(?:process|Bun|console|fetch|require|import\.meta|globalThis|Deno|XMLHttpRequest|WebSocket)\b/;

async function reach(entry: string, files: Record<string, string> = {}) {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    files,
    define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
    packages: "external",
    target: "bun",
  });
  const code = await Promise.all(build.outputs.map((output) => output.text()));
  const text = code.join("\n");
  const packages = new Bun.Transpiler({ loader: "js" }).scanImports(text).map(({ path }) => path);
  return { packages: [...new Set(packages)].sort(), ambient: AMBIENT.exec(text)?.[0] ?? null };
}

test("[control:T33-ROOT-PURE] the root export reaches zod only: no SDK, no environment and no I/O", async () => {
  expect(await reach("index.ts")).toEqual({ packages: ["zod"], ambient: null });
});

test("the same reading finds the SDK and fetch behind the gateway export", async () => {
  expect(await reach("gateway.ts")).toEqual({
    packages: ["@ai-sdk/gateway", "ai", "zod"],
    ambient: "fetch",
  });
});

test.each([
  ["NODE_ENV", "export const mode = process.env.NODE_ENV;", "process"],
  ["the console", 'export const log = () => console.log("sent");', "console"],
])("the same reading finds %s in a planted file", async (_, code, ambient) => {
  const planted = { [join(import.meta.dir, "planted.ts")]: code };
  expect(await reach("planted.ts", planted)).toEqual({ packages: [], ambient });
});
