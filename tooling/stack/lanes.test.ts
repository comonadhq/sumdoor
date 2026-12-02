import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  appPorts,
  DEFAULT_APP_BASE,
  DEFAULT_BASE,
  DEFAULT_PROJECT_ID,
  FORBIDDEN_BASES,
  LANE_PORTS,
  laneProjectId,
  LANES,
  supabasePorts,
} from "./lanes";

const RUNBOOK = resolve(import.meta.dir, "../../docs/RUNBOOK.md");

interface Column {
  readonly group: "project" | "app" | "supabase";
  readonly name: string;
  readonly value: string;
}

interface Row {
  readonly label: string;
  readonly columns: readonly Column[];
}

function stackColumns(projectId: string, appBase: number, supabaseBase: number): Column[] {
  return [
    { group: "project", name: "project_id", value: projectId },
    ...Object.entries(appPorts(appBase)).map(([name, port]): Column => ({
      group: "app",
      name,
      value: String(port),
    })),
    ...Object.entries(supabasePorts(supabaseBase)).map(([name, port]): Column => ({
      group: "supabase",
      name,
      value: String(port),
    })),
  ];
}

const DEFAULT_ROW: Row = {
  label: "default",
  columns: stackColumns(DEFAULT_PROJECT_ID, DEFAULT_APP_BASE, DEFAULT_BASE),
};

const EXPECTED_ROWS: readonly Row[] = [
  DEFAULT_ROW,
  ...LANES.map((lane): Row => ({
    label: lane,
    columns: stackColumns(laneProjectId(lane), LANE_PORTS[lane].app, LANE_PORTS[lane].supabase),
  })),
];

function localSection(text: string): string {
  const start = text.indexOf("\n## §local");
  if (start < 0) return "";
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

function cells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return [];
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim().replaceAll("`", ""));
}

function table(section: string, firstHeader: string): string[][] | undefined {
  const lines = section.split("\n");
  const at = lines.findIndex((line) => cells(line)[0] === firstHeader);
  if (at < 0) return undefined;
  const rows: string[][] = [];
  for (const line of lines.slice(at + 2)) {
    const row = cells(line);
    if (row.length === 0) break;
    rows.push(row);
  }
  return [cells(lines[at] ?? ""), ...rows];
}

function label(column: Column): string {
  return column.group === "project" ? column.name : `${column.group} ${column.name}`;
}

function checkLaneTable(section: string): string[] {
  const found = table(section, "Lane");
  if (found === undefined) return ["§local has no lane table"];
  const [header = [], ...rows] = found;
  const columns = DEFAULT_ROW.columns.map((column) => column.name);
  if (JSON.stringify(header) !== JSON.stringify(["Lane", ...columns])) {
    return [`the lane table header is ${header.join(" | ")}, not Lane | ${columns.join(" | ")}`];
  }
  const problems: string[] = [];
  for (const expected of EXPECTED_ROWS) {
    const row = rows.find((cellsOfRow) => cellsOfRow[0] === expected.label);
    if (row === undefined) {
      problems.push(`lane ${expected.label} is missing from the §local lane table`);
      continue;
    }
    expected.columns.forEach((column, index) => {
      const cell = row[index + 1];
      if (cell !== column.value) {
        problems.push(
          `lane ${expected.label}: ${label(column)} is ${cell} in RUNBOOK, ${column.value} in lanes.ts`,
        );
      }
    });
  }
  for (const [rowLabel] of rows) {
    if (!EXPECTED_ROWS.some((expected) => expected.label === rowLabel)) {
      problems.push(`lane ${rowLabel} is in the §local lane table but not in lanes.ts`);
    }
  }
  return problems;
}

function checkDefaultTable(section: string): string[] {
  const found = table(section, "Service");
  if (found === undefined) return ["§local has no default stack table"];
  const listed = found.slice(1).flatMap(([service = "", , port = ""]) => {
    const names = service.replace(/^Supabase /, "").split(" · ");
    const ports = port.split(" · ");
    return names.map((name, index) => ({ name, port: ports[index] ?? "nothing" }));
  });
  const expected = DEFAULT_ROW.columns.filter((column) => column.group !== "project");
  const problems: string[] = [];
  const length = Math.max(listed.length, expected.length);
  for (let index = 0; index < length; index++) {
    const row = listed[index];
    const column = expected[index];
    if (row?.name !== column?.name || row?.port !== column?.value) {
      const runbook = row === undefined ? "nothing" : `${row.name} ${row.port}`;
      const code = column === undefined ? "nothing" : `${label(column)} ${column.value}`;
      problems.push(`default stack table: ${runbook} in RUNBOOK, ${code} in lanes.ts`);
    }
  }
  return problems;
}

function checkForbiddenBases(section: string): string[] {
  const match = section.match(/`FORBIDDEN_BASES = \[([\d, ]*)\]`/);
  if (match === null) return ["§local does not list FORBIDDEN_BASES"];
  const listed = (match[1] ?? "").split(",").map((base) => Number(base.trim()));
  if (JSON.stringify(listed) === JSON.stringify(FORBIDDEN_BASES)) return [];
  return [
    `FORBIDDEN_BASES is [${listed.join(", ")}] in RUNBOOK, [${FORBIDDEN_BASES.join(", ")}] in lanes.ts`,
  ];
}

function checkRunbook(text: string): string[] {
  const section = localSection(text);
  return [
    ...checkLaneTable(section),
    ...checkDefaultTable(section),
    ...checkForbiddenBases(section),
  ];
}

const REAL = readFileSync(RUNBOOK, "utf8");

function planted(find: string, replace: string): string {
  const count = REAL.split(find).length - 1;
  if (count !== 1) throw new Error(`planted: ${JSON.stringify(find)} matched ${count} times`);
  return REAL.replace(find, replace);
}

describe("RUNBOOK §local port tables equal lanes.ts", () => {
  test("the lane table, the default stack table and FORBIDDEN_BASES match cell for cell", () => {
    expect(checkRunbook(REAL)).toEqual([]);
  });

  const reds: [string, () => string, string[]][] = [
    [
      "one lane cell changed names the lane and the column",
      () =>
        planted(
          "| a | `sumdoor-a` | 3510 | 3511 | 3512 | 3513 | 56720 | 56721 | 56722 |",
          "| a | `sumdoor-a` | 3510 | 3511 | 3512 | 3513 | 56720 | 56721 | 56723 |",
        ),
      ["lane a: supabase db is 56723 in RUNBOOK, 56722 in lanes.ts"],
    ],
    [
      "a lane row dropped",
      () =>
        planted(
          "| c | `sumdoor-c` | 3530 | 3531 | 3532 | 3533 | 56920 | 56921 | 56922 | 56923 | 56924 | 56925 | 56927 | 56928 |\n",
          "",
        ),
      ["lane c is missing from the §local lane table"],
    ],
    [
      "a lane row lanes.ts does not have",
      () =>
        planted(
          "| ops | `sumdoor-ops` |",
          "| d | `sumdoor-d` | 3550 | 3551 | 3552 | 3553 | 57120 | 57121 | 57122 | 57123 | 57124 | 57125 | 57127 | 57128 |\n| ops | `sumdoor-ops` |",
        ),
      ["lane d is in the §local lane table but not in lanes.ts"],
    ],
    [
      "a column lanes.ts does not have",
      () =>
        planted("| smtp | analytics | vector |\n", "| smtp | inspector | analytics | vector |\n"),
      [
        "the lane table header is Lane | project_id | website | dashboard | api | docs | shadow | api | db | studio | mailpit | smtp | inspector | analytics | vector, not Lane | project_id | website | dashboard | api | docs | shadow | api | db | studio | mailpit | smtp | analytics | vector",
      ],
    ],
    [
      "the lane table renamed away",
      () => planted("| Lane | `project_id` |", "| Stack | `project_id` |"),
      ["§local has no lane table"],
    ],
    [
      "a default stack port changed",
      () =>
        planted(
          "| dashboard | https://app.sumdoor.localhost | 3501 |",
          "| dashboard | https://app.sumdoor.localhost | 3504 |",
        ),
      ["default stack table: dashboard 3504 in RUNBOOK, app dashboard 3501 in lanes.ts"],
    ],
    [
      "a forbidden base dropped",
      () => planted("54620, 54720, 56020", "54620, 56020"),
      [
        "FORBIDDEN_BASES is [54320, 54330, 54420, 54520, 54620, 56020, 56120, 56220, 56320, 56420, 56520, 56620] in RUNBOOK, [54320, 54330, 54420, 54520, 54620, 54720, 56020, 56120, 56220, 56320, 56420, 56520, 56620] in lanes.ts",
      ],
    ],
  ];
  for (const [name, text, problems] of reds) {
    test(`planted: ${name} reds`, () => {
      expect(checkRunbook(text())).toEqual(problems);
    });
  }
});
