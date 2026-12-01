import { z } from "zod";

export const TABLE_SETTINGS_COOKIE = "sumdoor_table_settings";
export const AMOUNT_COLUMN_MIN_WIDTH_PX = 168;
export const DEFAULT_COLUMN_MIN_WIDTH_PX = 64;
export const MAX_COLUMN_WIDTH_PX = 720;
export const MAX_COOKIE_BYTES = 3800;
export const COOKIE_MAX_AGE_SECONDS = 31_536_000;

export interface TableColumnSettings {
  readonly visibility: Readonly<Record<string, boolean>>;
  readonly sizing: Readonly<Record<string, number>>;
  readonly order: readonly string[];
}

export type TableSettingsStore = Readonly<Record<string, TableColumnSettings>>;

export interface TableColumnDefaults {
  readonly order: readonly string[];
  readonly minWidths: Readonly<Record<string, number>>;
  readonly defaultWidths: Readonly<Record<string, number>>;
  readonly nonHideableIds?: ReadonlySet<string>;
  readonly stickyIds?: ReadonlySet<string>;
}

const SINGLE_TABLE_SCHEMA = z.object({
  visibility: z.record(z.string(), z.boolean()).default({}),
  sizing: z.record(z.string(), z.number().finite()).default({}),
  order: z.array(z.string()).default([]),
});

const STORE_SCHEMA = z.record(z.string().min(1).max(64), SINGLE_TABLE_SCHEMA);

export function clampColumnWidth(width: number, minWidth: number): number {
  const floor = Math.max(DEFAULT_COLUMN_MIN_WIDTH_PX, Math.round(minWidth));
  if (!Number.isFinite(width)) return floor;
  return Math.min(MAX_COLUMN_WIDTH_PX, Math.max(floor, Math.round(width)));
}

export function sanitizeColumnOrder(
  savedOrder: readonly string[],
  defaultOrder: readonly string[],
  stickyIds: ReadonlySet<string> = new Set(),
): string[] {
  const valid = new Set(defaultOrder);
  const stickyPrefix = defaultOrder.filter((id) => stickyIds.has(id));
  const stickySet = new Set(stickyPrefix);
  const seen = new Set<string>(stickyPrefix);
  const tail: string[] = [];

  for (const id of savedOrder) {
    if (valid.has(id) && !stickySet.has(id) && !seen.has(id)) {
      seen.add(id);
      tail.push(id);
    }
  }
  for (const id of defaultOrder) {
    if (!seen.has(id)) {
      seen.add(id);
      tail.push(id);
    }
  }
  return [...stickyPrefix, ...tail];
}

export function sanitizeTableSettings(
  saved: TableColumnSettings | undefined,
  defaults: TableColumnDefaults,
): TableColumnSettings {
  const nonHideable = defaults.nonHideableIds ?? new Set<string>();
  const sticky = defaults.stickyIds ?? new Set<string>();
  const validIds = new Set(defaults.order);

  const visibility: Record<string, boolean> = {};
  if (saved !== undefined) {
    for (const [id, visible] of Object.entries(saved.visibility)) {
      if (!validIds.has(id)) continue;
      visibility[id] = nonHideable.has(id) || sticky.has(id) ? true : visible;
    }
  }

  const sizing: Record<string, number> = {};
  for (const id of defaults.order) {
    const minWidth = Math.max(
      defaults.minWidths[id] ?? DEFAULT_COLUMN_MIN_WIDTH_PX,
      id === "amount" ? AMOUNT_COLUMN_MIN_WIDTH_PX : DEFAULT_COLUMN_MIN_WIDTH_PX,
    );
    const raw = saved?.sizing[id] ?? defaults.defaultWidths[id] ?? minWidth;
    sizing[id] = clampColumnWidth(raw, minWidth);
  }

  const order = sanitizeColumnOrder(saved?.order ?? [], defaults.order, sticky);
  return { visibility, sizing, order };
}

export function parseTableSettingsCookie(raw: string | undefined): TableSettingsStore {
  if (raw === undefined || raw.trim() === "") return {};
  try {
    const trimmed = raw.trim();
    const decoded = trimmed.startsWith("{") ? trimmed : decodeURIComponent(trimmed);
    const json: unknown = JSON.parse(decoded);
    const parsed = STORE_SCHEMA.safeParse(json);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function readTableSettings(
  rawCookie: string | undefined,
  tableId: string,
  defaults: TableColumnDefaults,
): TableColumnSettings {
  const store = parseTableSettingsCookie(rawCookie);
  const saved = Object.hasOwn(store, tableId) ? store[tableId] : undefined;
  return sanitizeTableSettings(saved, defaults);
}

export function updateTableSettingsStore(
  store: TableSettingsStore,
  tableId: string,
  next: TableColumnSettings,
): TableSettingsStore {
  const nextStore: Record<string, TableColumnSettings> = {};
  for (const [key, value] of Object.entries(store)) {
    if (key !== tableId) nextStore[key] = value;
  }
  nextStore[tableId] = next;
  return nextStore;
}

export function serializeTableSettingsCookie(store: TableSettingsStore): string {
  const fullEncoded = encodeURIComponent(JSON.stringify(store));
  if (fullEncoded.length <= MAX_COOKIE_BYTES) return fullEncoded;

  const entries = Object.entries(store);
  const kept: Array<readonly [string, TableColumnSettings]> = [];
  let encoded = encodeURIComponent("{}");

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry === undefined) continue;
    const [key, value] = entry;
    const candidates: readonly TableColumnSettings[] = [
      value,
      { visibility: value.visibility, sizing: value.sizing, order: [] },
      { visibility: value.visibility, sizing: {}, order: [] },
    ];
    let fitted = false;
    for (const candidateValue of candidates) {
      const nextPairs: Array<readonly [string, TableColumnSettings]> = [
        [key, candidateValue],
        ...kept,
      ];
      const nextStore = Object.fromEntries(nextPairs);
      const nextEncoded = encodeURIComponent(JSON.stringify(nextStore));
      if (nextEncoded.length <= MAX_COOKIE_BYTES) {
        kept.unshift([key, candidateValue]);
        encoded = nextEncoded;
        fitted = true;
        break;
      }
    }
    if (!fitted && kept.length > 0) break;
  }

  return encoded;
}

export function readCookieValueFromDocument(
  cookieString: string,
  name: string,
): string | undefined {
  for (const part of cookieString.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return undefined;
}

export function formatTableSettingsCookieHeader(serialized: string): string {
  return `${TABLE_SETTINGS_COOKIE}=${serialized}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
}
