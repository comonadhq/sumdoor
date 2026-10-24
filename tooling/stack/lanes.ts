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
