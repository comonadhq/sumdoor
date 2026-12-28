import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkCopyLiterals, loadBaseline, scanCopyLiterals } from "./copy-literals";

const REPO_ROOT = join(import.meta.dir, "..", "..");

describe("copy-literals lint (ADR 0023 D8) [control:copy-literals]", () => {
  test("accepts keyed translations, <code>/<Kbd>, and allowlisted gallery/admin/brand paths", () => {
    expect(
      checkCopyLiterals(
        "apps/dashboard/src/components/header.tsx",
        `export const H = ({ t }: { t: (k: string) => string }) => <header><h1>{t("title")}</h1><Kbd label={t("k")}>⌘K</Kbd><code>/v1</code></header>;`,
      ),
    ).toEqual([]);
    expect(
      checkCopyLiterals(
        "apps/dashboard/src/components/design-system/gallery.tsx",
        `export const G = () => <h1>Design system</h1>;`,
      ),
    ).toEqual([]);
  });

  test("rejects planted JSX text, JSX expression literals, and user-facing prop literals including on <Kbd>/<code>", () => {
    expect(
      checkCopyLiterals(
        "apps/dashboard/src/components/planted.tsx",
        [
          `export const P = () => (`,
          `  <div>`,
          `    <button title="Save now" aria-label="Confirm">Save</button>`,
          `    <button title={\`Save template\`}>{"Save expr"}</button>`,
          `    <span>{\`Template child\`}</span>`,
          `    <Kbd label="Open menu">⌘K</Kbd>`,
          `    <EmptyState action={<button title="Go">Back home</button>} />`,
          `    <span>{ok ? "Done" : "Failed"}</span>`,
          `  </div>`,
          `);`,
        ].join("\n"),
      ),
    ).toEqual([
      'prop title literal "Save now"',
      'prop aria-label literal "Confirm"',
      'JSX text literal "Save"',
      'prop title literal "Save template"',
      'JSX text literal "Save expr"',
      'JSX text literal "Template child"',
      'prop label literal "Open menu"',
      'prop title literal "Go"',
      'JSX text literal "Back home"',
      'JSX text literal "Done"',
      'JSX text literal "Failed"',
    ]);
  });

  test("scans repository cleanly and rejects planted catalogue files outside packages/i18n", () => {
    const repo = scanCopyLiterals(REPO_ROOT);
    expect(repo.files).toBeGreaterThan(0);
    expect(repo.problems).toEqual([]);

    const baseline = loadBaseline(join(REPO_ROOT, "tooling/lint/copy-literals.baseline.txt"));
    expect([...baseline]).toEqual([]);

    const temp = mkdtempSync(join(tmpdir(), "sumdoor-copy-literals-"));
    try {
      for (const [rel, body] of Object.entries({
        "apps/dashboard/src/locales/en-GB.ts": `export default { hello: "Hello" };`,
        "apps/dashboard/src/components/ok.tsx": `export const Ok = () => <div />;`,
        "packages/email/src/Broken.tsx": `export const Bad = () => <p>Save now</p>;`,
        "packages/ui/src/components/ok.tsx": `export const Ui = () => <span />;`,
        "packages/i18n/messages/en-GB/common/spine.json": `{"ok":"OK"}`,
      })) {
        const full = join(temp, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, body);
      }
      const scanned = scanCopyLiterals(temp, join(temp, "missing-baseline.txt"));
      expect(scanned.problems).toEqual([
        "apps/dashboard/src/locales/en-GB.ts: copy catalogue must live in packages/i18n",
        'packages/email/src/Broken.tsx: JSX text literal "Save now"',
      ]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
