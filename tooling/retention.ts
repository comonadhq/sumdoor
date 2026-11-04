import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { rowCells, section } from "./markdown";
import type { GateReport, Sources } from "./source";

const rule = z.strictObject({
  keep: z.string().regex(/^(?:space_life|global|P\d+[DMY])$/),
  from: z.string().optional(),
  where: z.record(z.string(), z.string()).optional(),
  action: z.union([z.literal("delete"), z.strictObject({ null: z.array(z.string()).min(1) })]),
  objects: z.string().optional(),
  keep_latest_per: z.string().optional(),
});
const retention = z.strictObject({ rules: z.array(rule).min(1), export: z.boolean() });
type Retention = z.infer<typeof retention>;

function scheduleClause(text: string): Retention | undefined {
  const plain = text.replace(/`/g, "");
  const exported = !/no export/.test(plain) && /\bexport\b/.test(plain);
  if (/^(space_life|global), delete/.test(plain))
    return {
      rules: [{ keep: plain.startsWith("global") ? "global" : "space_life", action: "delete" }],
      export: exported,
    };
  if (/^revoked:/.test(plain)) {
    const first = /^revoked: (P\d+[DMY]) from ([a-z_]+)/.exec(plain);
    if (!first?.[1] || !first[2]) return undefined;
    const second = /(?:not revoked with an expiry:|otherwise) (P\d+[DMY]) from ([a-z_]+)/.exec(
      plain,
    );
    if (!second?.[1] || !second[2]) return undefined;
    return {
      rules: [
        { keep: first[1], from: first[2], where: { revoked_at: "not_null" }, action: "delete" },
        {
          keep: second[1],
          from: second[2],
          where: plain.includes("not revoked with an expiry")
            ? { revoked_at: "null", expires_at: "not_null" }
            : { revoked_at: "null" },
          action: "delete",
        },
        ...(plain.includes("neither: space_life")
          ? [
              {
                keep: "space_life",
                where: { revoked_at: "null", expires_at: "null" },
                action: "delete" as const,
              },
            ]
          : []),
      ],
      export: exported,
    };
  }
  const timed = /^(P\d+[DMY]) from ([a-z_]+), delete/.exec(plain);
  if (timed?.[1] && timed[2])
    return { rules: [{ keep: timed[1], from: timed[2], action: "delete" }], export: exported };
  return undefined;
}

export function checkRetention(files: Sources): GateReport {
  const privacy = files.get("docs/PRIVACY.md");
  if (!privacy) return { diagnostics: ["retention: missing PRIVACY.md"], pending: [] };
  const schedules = new Map<string, string>();
  for (const line of section(privacy, /^## 3\. Retention schedule/, "PRIVACY.md")) {
    const cells = rowCells(line);
    if (!cells?.[0]?.startsWith("`")) continue;
    for (const match of cells[0].matchAll(/`([^`]+)`/g))
      if (match[1])
        schedules.set(match[1].includes(".") ? match[1] : `public.${match[1]}`, cells[1] ?? "");
  }
  const diagnostics: string[] = [];
  const declared = new Set<string>();
  for (const [path, text] of files) {
    if (!/^packages\/supabase\/supabase\/schemas\/[^/]+\.sql$/.test(path)) continue;
    const sql = text.replace(/--[^\n]*/g, "");
    for (const match of sql.matchAll(
      /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?"?(public|private)"?\."?([a-z_][a-z0-9_]*)"?/gi,
    )) {
      const name = `${match[1]?.toLowerCase()}.${match[2]?.toLowerCase()}`;
      declared.add(name);
      const comments = [
        ...sql.matchAll(
          /comment\s+on\s+table\s+"?(public|private)"?\."?([a-z_][a-z0-9_]*)"?\s+is\s+'((?:[^']|'')*)'\s*;/gi,
        ),
      ].filter((comment) => `${comment[1]?.toLowerCase()}.${comment[2]?.toLowerCase()}` === name);
      const raw =
        comments.length === 1
          ? /retention:\s*(\{[\s\S]*\})\s*$/.exec((comments[0]?.[3] ?? "").replace(/''/g, "'"))?.[1]
          : undefined;
      if (!raw) {
        diagnostics.push(`${name}: missing unique retention clause`);
        continue;
      }
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        diagnostics.push(`${name}: invalid retention JSON`);
        continue;
      }
      const parsed = retention.safeParse(data);
      if (!parsed.success) {
        diagnostics.push(`${name}: invalid retention shape`);
        continue;
      }
      const cell = schedules.get(name);
      if (!cell) {
        diagnostics.push(`${name}: missing PRIVACY.md schedule`);
        continue;
      }
      const expected = scheduleClause(cell);
      if (!expected) {
        diagnostics.push(`${name}: unsupported PRIVACY.md clause: ${cell}`);
        continue;
      }
      if (!isDeepStrictEqual(parsed.data, expected))
        diagnostics.push(`${name}: retention differs from PRIVACY.md`);
    }
  }
  return {
    diagnostics,
    pending: [...schedules.keys()]
      .filter((name) => !declared.has(name))
      .map((name) => `${name}: table not built`),
  };
}
