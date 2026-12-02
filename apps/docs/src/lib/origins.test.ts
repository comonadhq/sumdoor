import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { config as vercelConfig } from "../../vercel";
import { DEFAULT_API_URL, DEFAULT_APP_URL, safeOrigin } from "./origins";

const CONTENT_DIR = resolve(import.meta.dir, "../../content/docs");

describe("safeOrigin", () => {
  test("returns the origin for valid http and https URLs", () => {
    expect(safeOrigin("https://api.sumdoor.com/", DEFAULT_API_URL)).toBe("https://api.sumdoor.com");
    expect(safeOrigin("http://localhost:3542/extra", DEFAULT_API_URL)).toBe(
      "http://localhost:3542",
    );
  });

  test("falls back on empty, malformed or non-http schemes", () => {
    expect(safeOrigin(undefined, DEFAULT_APP_URL)).toBe(DEFAULT_APP_URL);
    expect(safeOrigin("  ", DEFAULT_APP_URL)).toBe(DEFAULT_APP_URL);
    expect(safeOrigin("javascript:alert(1)", DEFAULT_APP_URL)).toBe(DEFAULT_APP_URL);
    expect(safeOrigin("not-a-url", DEFAULT_APP_URL)).toBe(DEFAULT_APP_URL);
  });
});

describe("apps/docs shell contracts [control:V-vercel-docs]", () => {
  test("vercel.ts pins Fluid Compute in lhr1", () => {
    expect(vercelConfig).toEqual({ fluid: true, regions: ["lhr1"] });
  });

  test("meta.json pages exist as MDX documents", () => {
    const parsed: unknown = JSON.parse(readFileSync(resolve(CONTENT_DIR, "meta.json"), "utf8"));
    const pages =
      typeof parsed === "object" &&
      parsed !== null &&
      "pages" in parsed &&
      Array.isArray(parsed.pages)
        ? parsed.pages.filter((entry): entry is string => typeof entry === "string")
        : [];
    expect(pages.length).toBeGreaterThan(0);
    for (const slug of pages) {
      expect(existsSync(resolve(CONTENT_DIR, `${slug}.mdx`))).toBe(true);
    }
  });
});
