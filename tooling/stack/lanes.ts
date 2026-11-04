export const LANES = ["a", "b", "c", "ops"] as const;
export type Lane = (typeof LANES)[number];

export interface StackBases {
  readonly app: number;
  readonly supabase: number;
}

export interface AppPorts {
  readonly website: number;
  readonly dashboard: number;
  readonly api: number;
  readonly docs: number;
}

export interface SupabasePorts {
  readonly shadow: number;
  readonly api: number;
  readonly db: number;
  readonly studio: number;
  readonly mailpit: number;
  readonly smtp: number;
  readonly analytics: number;
  readonly vector: number;
}

// Source: docs/product/blocks/B04.md, Contracts › Ports and lanes (D63).
export const DEFAULT_BASE = 54820;
export const DEFAULT_APP_BASE = 3500;
export const DEFAULT_PROJECT_ID = "nech";

export const LANE_PORTS: Readonly<Record<Lane, StackBases>> = {
  a: { app: 3510, supabase: 56720 },
  b: { app: 3520, supabase: 56820 },
  c: { app: 3530, supabase: 56920 },
  ops: { app: 3540, supabase: 57020 },
};

export const FORBIDDEN_BASES: readonly number[] = [
  54320, 54330, 54420, 54520, 54620, 54720, 56020, 56120, 56220, 56320, 56420, 56520, 56620,
];

export function laneProjectId(lane: Lane): string {
  return `${DEFAULT_PROJECT_ID}-${lane}`;
}

export function appPorts(base: number): AppPorts {
  return { website: base, dashboard: base + 1, api: base + 2, docs: base + 3 };
}

export function supabasePorts(base: number): SupabasePorts {
  return {
    shadow: base,
    api: base + 1,
    db: base + 2,
    studio: base + 3,
    mailpit: base + 4,
    smtp: base + 5,
    analytics: base + 7,
    vector: base + 8,
  };
}

export interface PortBlock {
  readonly first: number;
  readonly last: number;
}

export const SUPABASE_BLOCK_SIZE = 10;
export const APP_BLOCK_SIZE = 4;
export const LAST_PORT = 65535;

export function supabaseBlock(base: number): PortBlock {
  return { first: base, last: base + SUPABASE_BLOCK_SIZE - 1 };
}

export function appBlock(base: number): PortBlock {
  return { first: base, last: base + APP_BLOCK_SIZE - 1 };
}

export function overlaps(a: PortBlock, b: PortBlock): boolean {
  return a.first <= b.last && b.first <= a.last;
}

export function blockPorts(block: PortBlock): number[] {
  return Array.from({ length: block.last - block.first + 1 }, (_, index) => block.first + index);
}

// Source: packages/supabase/supabase/config.toml, the default stack's edge inspector and pooler.
export function configOnlyPorts(base: number): {
  readonly inspector: number;
  readonly pooler: number;
} {
  return { inspector: base + 6, pooler: base + 9 };
}

export function span(block: PortBlock): string {
  return `${block.first}–${block.last}`;
}

export interface Reserved {
  readonly block: PortBlock;
  readonly owner: string;
}

export function reservedBlocks(lane: Lane): Reserved[] {
  const shared = (block: PortBlock) => ({
    block,
    owner: `the shared default stack's ${span(block)}`,
  });
  return [
    shared(supabaseBlock(DEFAULT_BASE)),
    shared(appBlock(DEFAULT_APP_BASE)),
    ...FORBIDDEN_BASES.map(supabaseBlock).map((block) => ({
      block,
      owner: `${span(block)}, a FORBIDDEN_BASES block another local project uses`,
    })),
    ...LANES.filter((name) => name !== lane).flatMap((other) =>
      [supabaseBlock(LANE_PORTS[other].supabase), appBlock(LANE_PORTS[other].app)].map((block) => ({
        block,
        owner: `lane ${other}'s ${span(block)}`,
      })),
    ),
  ];
}

export type LaneArg =
  | { readonly ok: true; readonly lane: Lane }
  | { readonly ok: false; readonly problem: string };

export function parseLane(raw: string): LaneArg {
  const lane = LANES.find((known) => known === raw);
  if (lane !== undefined) return { ok: true, lane };
  const pick = "pick a, b, c or ops";
  if (raw === "default" || raw === DEFAULT_PROJECT_ID) {
    return {
      ok: false,
      problem: `lane ${raw} is the shared stack (project ${DEFAULT_PROJECT_ID}); ${pick}`,
    };
  }
  return { ok: false, problem: `unknown lane ${raw}; ${pick}` };
}

// Source: docs/product/programme.md §3 rule 8.
export const LANE_MINUTES: Readonly<Record<string, number>> = { ops: 0, a: 1, b: 2, c: 3 };
