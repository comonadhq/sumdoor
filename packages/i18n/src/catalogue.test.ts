import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";
import { createTranslator } from "use-intl/core";
import manifestJson from "../locales.json";
import { LOCALES_MANIFEST_SCHEMA } from "./manifest-schema";
import {
  deepMergeUnique,
  enGB,
  LANE_KEYS,
  type MessageKey,
  type MessageTree,
  SPLIT_NAMESPACES,
  STATUS_MESSAGE_KEYS,
  type StatusWord,
} from "./namespaces";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(THIS_DIR, "..");
const REPO_ROOT = join(PKG_ROOT, "..", "..");
const EN_GB_DIR = join(PKG_ROOT, "messages", "en-GB");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectLeafEntries(
  tree: Record<string, unknown>,
  prefix: string,
): Array<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (typeof value === "string") {
      entries.push([path, value]);
    } else if (isRecord(value)) {
      entries.push(...collectLeafEntries(value, path));
    } else {
      throw new Error(`Unexpected non-string leaf at ${path}`);
    }
  }
  return entries;
}

function unsortedKeyPaths(tree: Record<string, unknown>, prefix = ""): string[] {
  const keys = Object.keys(tree);
  const sorted = [...keys].sort();
  const problems: string[] = [];
  if (keys.join("\0") !== sorted.join("\0")) {
    problems.push(prefix || "<root>");
  }
  for (const key of keys) {
    const value = tree[key];
    if (isRecord(value)) {
      problems.push(...unsortedKeyPaths(value, prefix === "" ? key : `${prefix}.${key}`));
    }
  }
  return problems;
}

function collectUsedLiterals(roots: readonly string[]): {
  readonly literals: ReadonlySet<string>;
  readonly templateCalls: readonly string[];
} {
  const literals = new Set<string>();
  const templateCalls: string[] = [];

  for (const relRoot of roots) {
    const absRoot = join(REPO_ROOT, relRoot);
    if (!existsSync(absRoot)) continue;
    for (const rel of readdirSync(absRoot, { recursive: true, encoding: "utf8" })) {
      if (!/\.(?:ts|tsx)$/.test(rel) || rel.includes(".test.") || rel.includes(".test-d.")) {
        continue;
      }
      const fullPath = join(absRoot, rel);
      const source = readFileSync(fullPath, "utf8");
      const parsed = parseSync(fullPath, source);
      if (parsed.errors.length > 0) continue;

      const namespaces = new Set<string>();
      const callKeys: string[] = [];
      const stack: unknown[] = [parsed.program];
      while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
          stack.push(...node);
          continue;
        }
        if (!isRecord(node)) continue;

        if (node.type === "Literal" && typeof node.value === "string") {
          literals.add(node.value);
        }

        if (node.type === "CallExpression" && isRecord(node.callee)) {
          const calleeName =
            node.callee.type === "Identifier" && typeof node.callee.name === "string"
              ? node.callee.name
              : null;

          if (
            (calleeName === "useTranslations" || calleeName === "getTranslations") &&
            Array.isArray(node.arguments)
          ) {
            const first = node.arguments[0];
            if (isRecord(first) && first.type === "Literal" && typeof first.value === "string") {
              namespaces.add(first.value);
            }
          }

          const isTranslatorCall =
            calleeName === "t" ||
            (node.callee.type === "MemberExpression" &&
              isRecord(node.callee.object) &&
              node.callee.object.type === "Identifier" &&
              node.callee.object.name === "t" &&
              isRecord(node.callee.property) &&
              node.callee.property.type === "Identifier" &&
              (node.callee.property.name === "rich" || node.callee.property.name === "markup"));

          if (isTranslatorCall && Array.isArray(node.arguments)) {
            const first = node.arguments[0];
            if (
              isRecord(first) &&
              first.type === "TemplateLiteral" &&
              Array.isArray(first.expressions) &&
              first.expressions.length > 0
            ) {
              templateCalls.push(`${relRoot}/${rel}`);
            }
            if (isRecord(first) && first.type === "Literal" && typeof first.value === "string") {
              callKeys.push(first.value);
            }
          }
        }

        for (const [k, child] of Object.entries(node)) {
          if (k !== "type" && typeof child === "object" && child !== null) {
            stack.push(child);
          }
        }
      }

      for (const key of callKeys) {
        literals.add(key);
        for (const ns of namespaces) {
          literals.add(`${ns}.${key}`);
        }
      }
    }
  }

  return { literals, templateCalls };
}

function findUnusedKeys(
  allKeys: readonly string[],
  usedLiterals: ReadonlySet<string>,
  knownRecordKeys: readonly string[],
): string[] {
  const used = new Set([...usedLiterals, ...knownRecordKeys]);
  return allKeys.filter((key) => !used.has(key));
}

describe("i18n catalogue gate (ADR 0023 D2, D5, D8) [control:i18n-catalogue]", () => {
  test("locales.json satisfies manifest schema invariants and rejects planted invalid manifests", () => {
    expect(LOCALES_MANIFEST_SCHEMA.safeParse(manifestJson).success).toBe(true);

    const unreleasedSource = LOCALES_MANIFEST_SCHEMA.safeParse({
      source: "en-GB",
      locales: [{ tag: "en-GB", status: "draft" }],
    });
    expect(unreleasedSource.success).toBe(false);

    const releasedOverDraft = LOCALES_MANIFEST_SCHEMA.safeParse({
      source: "en-GB",
      locales: [
        { tag: "en-GB", status: "released" },
        { tag: "fr-FR", status: "draft" },
        { tag: "fr-CA", parent: "fr-FR", status: "released", review_ref: "nech-ai/nech#999" },
      ],
    });
    expect(releasedOverDraft.success).toBe(false);
  });

  test("every en-GB JSON file has sorted keys, valid ICU MessageFormat syntax, and <namespace>.<path> ids", () => {
    const entries = collectLeafEntries(enGB, "");
    expect(entries.length).toBeGreaterThan(0);

    for (const [fullKey, template] of entries) {
      expect(fullKey).toMatch(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/);
      const t = createTranslator({
        locale: "en-GB",
        messages: { probe: template },
        onError(error) {
          throw error;
        },
        getMessageFallback({ error }) {
          throw error;
        },
      });
      const placeholders = [...template.matchAll(/\{([a-zA-Z0-9_]+)(?:,|\})/g)].map(
        (match) => match[1] ?? "",
      );
      const richTags = [...template.matchAll(/<([a-zA-Z0-9_]+)>/g)].map((match) => match[1] ?? "");
      const values: Record<string, string | number> = {};
      for (const name of placeholders) values[name] = name === "count" ? 2 : "value";
      if (richTags.length > 0) {
        const richValues: Record<string, string | number | ((chunks: unknown) => string)> = {
          ...values,
        };
        for (const tag of richTags) richValues[tag] = (chunks) => String(chunks);
        expect(() => t.rich("probe", richValues)).not.toThrow();
      } else {
        expect(() => t("probe", values)).not.toThrow();
      }
    }

    const jsonFiles = readdirSync(EN_GB_DIR, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".json"),
    );
    const unsorted: string[] = [];
    for (const rel of jsonFiles) {
      const parsed: unknown = JSON.parse(readFileSync(join(EN_GB_DIR, rel), "utf8"));
      if (isRecord(parsed)) {
        for (const path of unsortedKeyPaths(parsed)) {
          unsorted.push(`${rel}: ${path}`);
        }
      }
    }
    expect(unsorted).toEqual([]);
  });

  test("split namespaces merge with zero collisions, equal the union of lane files, and red on planted collisions", () => {
    for (const ns of SPLIT_NAMESPACES) {
      const nsDir = join(EN_GB_DIR, ns);
      const laneFiles = readdirSync(nsDir)
        .filter((file) => file.endsWith(".json"))
        .map((file) => file.replace(/\.json$/, ""));
      for (const lane of laneFiles) {
        expect<readonly string[]>(LANE_KEYS).toContain(lane);
      }
      const parts = laneFiles.map((lane) => {
        const tree: MessageTree = JSON.parse(readFileSync(join(nsDir, `${lane}.json`), "utf8"));
        return { lane, tree };
      });
      const merged = deepMergeUnique(parts, ns);
      const unionKeys = parts
        .flatMap((part) => collectLeafEntries(part.tree, ns).map(([key]) => key))
        .sort();
      const mergedKeys = collectLeafEntries(merged, ns)
        .map(([key]) => key)
        .sort();
      expect(mergedKeys).toEqual(unionKeys);
      expect(
        collectLeafEntries(enGB[ns], ns)
          .map(([key]) => key)
          .sort(),
      ).toEqual(unionKeys);
    }

    expect(() =>
      deepMergeUnique(
        [
          { lane: "spine", tree: { close: "Close" } },
          { lane: "a", tree: { close: "Dismiss" } },
        ],
        "ui",
      ),
    ).toThrow(/collision at "ui\.close"/);

    expect(() =>
      deepMergeUnique(
        [
          { lane: "spine", tree: { theme: { light: "Light" } } },
          { lane: "b", tree: { theme: "Theme" } },
        ],
        "common",
      ),
    ).toThrow(/collision at "common\.theme"/);
  });

  test("no template translator keys exist, every en-GB key is used, and planted orphan keys fail", () => {
    const scan = collectUsedLiterals(["apps/dashboard/src", "packages/i18n/src"]);
    expect(scan.templateCalls).toEqual([]);

    const allKeys = collectLeafEntries(enGB, "").map(([key]) => key);
    const directAccessKeys: string[] = [
      "common.appTitle",
      "common.appDescription",
      "common.loading",
      "ui.close",
      "ui.commandTitle",
      "ui.commandDescription",
      ...Object.values(STATUS_MESSAGE_KEYS),
    ];

    expect(findUnusedKeys(allKeys, scan.literals, directAccessKeys)).toEqual([]);

    expect(
      findUnusedKeys([...allKeys, "shell.orphanUnusedKey"], scan.literals, directAccessKeys),
    ).toEqual(["shell.orphanUnusedKey"]);

    const expectedWords: readonly StatusWord[] = [
      "synced",
      "updating",
      "partial",
      "needs_review",
      "error",
      "not_available",
      "archived",
    ];
    for (const word of expectedWords) {
      const key: MessageKey = STATUS_MESSAGE_KEYS[word];
      expect(allKeys).toContain(key);
    }
  });

  test("planted unknown keys in createServerTranslator and MessageKey fail tsc --noEmit", () => {
    const probePath = join(THIS_DIR, "__planted_unknown_key_probe__.ts");
    writeFileSync(
      probePath,
      [
        'import { createServerTranslator, type MessageKey } from "./index";',
        'const t = createServerTranslator({ locale: "en-GB", namespace: "common" });',
        'export const badServer = t("doesNotExistInEnGb");',
        'export const badNavKey: MessageKey = "shell.nav.doesNotExist";',
        "",
      ].join("\n"),
    );
    try {
      const result = spawnSync(
        "bunx",
        ["tsc", "--noEmit", "--project", join(PKG_ROOT, "tsconfig.json")],
        {
          cwd: PKG_ROOT,
          encoding: "utf8",
        },
      );
      expect(result.status).not.toBe(0);
      const output = `${result.stdout}\n${result.stderr}`;
      expect(output).toContain("doesNotExistInEnGb");
      expect(output).toContain("shell.nav.doesNotExist");
    } finally {
      rmSync(probePath, { force: true });
    }
  });
});
