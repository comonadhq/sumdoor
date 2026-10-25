export interface Cache<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): void;
  delete(key: K): void;
}

// Source: B05 Contracts › Principal + bearer dispatch (5 min). The brief sets no entry cap.
export const LOOKUP_TTL_MS = 300_000;
export const LOOKUP_MAX_ENTRIES = 1_000;

export { createLruCache, type LruOptions } from "./lru";
