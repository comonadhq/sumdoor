import { z } from "zod";
import { printReport, repositorySources, type Sources } from "../source";

const door = z.strictObject({
  name: z.string().min(1),
  trpc: z.boolean(),
  rest: z.boolean(),
  mcp: z.boolean(),
  cli: z.boolean(),
  portalReason: z.string().min(1).optional(),
  destructive: z.boolean(),
  confirm: z.boolean(),
  mutation: z.boolean(),
  audit: z.boolean(),
});
export type Door = z.infer<typeof door>;
export type Verdict = "all doors" | "recorded" | "rest only" | "no cli" | "forbidden door" | "gap";

export function verdict(value: Door): Verdict {
  if (value.portalReason)
    return value.rest || value.mcp || value.cli ? "forbidden door" : "recorded";
  if (!value.trpc || !value.rest) return "gap";
  if (!value.mcp) return "rest only";
  if (!value.cli) return "no cli";
  return "all doors";
}

export function doorDiagnostics(values: readonly Door[]): readonly string[] {
  return values.flatMap((value) => {
    const result = verdict(value);
    return [
      ...(["all doors", "recorded"].includes(result) ? [] : [`${value.name}: ${result}`]),
      ...(value.destructive && !value.confirm
        ? [`${value.name}: destructive Door lacks confirm`]
        : []),
      ...(value.mutation && !value.audit ? [`${value.name}: mutation lacks audit rung`] : []),
    ];
  });
}

export function checkDoors(files: Sources): readonly string[] {
  const raw = files.get("tooling/parity/registry.json");
  if (!raw) return ["Door parity advisory until B05/S5: registry inventory not built"];
  return doorDiagnostics(z.array(door).parse(JSON.parse(raw))).map(
    (line) => `Door parity advisory until B05/S5: ${line}`,
  );
}

if (import.meta.main) printReport({ diagnostics: [], pending: checkDoors(repositorySources()) });
