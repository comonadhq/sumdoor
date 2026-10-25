export const PAIR_KINDS = ["text", "non-text"] as const;
export type PairKind = (typeof PAIR_KINDS)[number];
// Source: the B06 Gates contract and ADR 0007 D7 (WCAG 2.2 AA: text 4.5:1, large or non-text 3:1).
export const FLOOR = { text: 4.5, "non-text": 3 } satisfies Record<PairKind, number>;

export type Pair = {
  readonly foreground: string;
  readonly background: string;
  readonly kind: PairKind;
};

export const BANDS = [
  "band-income",
  "band-essential",
  "band-discretionary",
  "band-fees",
  "band-savings",
  "band-debt",
  "band-kept",
  "band-refunds",
] as const;
export type Band = (typeof BANDS)[number];

const PAGE = ["background", "card"] as const;
const ROW = [...PAGE, "accent"] as const;
const SURFACES = [...ROW, "muted"] as const;
const LAYERED = [...SURFACES, "popover"] as const;
const STATUSES = ["positive", "warning", "info", "danger", "neutral"] as const;

function on(foreground: string, backgrounds: readonly string[], kind: PairKind): Pair[] {
  return backgrounds.map((background) => ({ foreground, background, kind }));
}

// Source: the role pairs of the P4 gallery that DZ-90 measured, and the popover pairs of DS-37.
export const PAIRS: readonly Pair[] = [
  ...on("foreground", SURFACES, "text"),
  ...on("card-foreground", ["card"], "text"),
  ...on("popover-foreground", ["popover", "accent"], "text"),
  ...on("muted-foreground", LAYERED, "text"),
  ...on("input", LAYERED, "non-text"),
  ...on("ring", LAYERED, "non-text"),
  ...on("primary", [...ROW, "popover"], "non-text"),
  ...on("primary-foreground", ["primary"], "text"),
  ...on("destructive", LAYERED, "text"),
  ...on("destructive-foreground", ["destructive"], "text"),
  ...on("inflow", [...SURFACES, "positive-soft"], "text"),
  ...on("transfer", ROW, "text"),
  ...on("pending", ROW, "text"),
  ...STATUSES.flatMap((status) => on(`${status}-ink`, [`${status}-soft`, ...ROW], "text")),
  ...BANDS.flatMap((band) => on(band, PAGE, "non-text")),
  ...on("data", PAGE, "non-text"),
  ...on("chart-axis", PAGE, "text"),
  ...on("chart-cursor", PAGE, "non-text"),
];

export const SEPARATION_PAIRS: readonly (readonly [Band, Band])[] = BANDS.flatMap((band, index) =>
  BANDS.slice(index + 1).map((other) => [band, other] as const),
);
// Source: design-system.md §9 and DZ-90 (11): below the nearest pair, dark income and savings at 0.0695.
export const SEPARATION_FLOOR = 0.065;
