import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  inspectAllowlistFiles,
  inspectGlobalsCss,
  inspectGlobalsCssText,
  inspectManifestEntries,
  inspectManifests,
  inspectSourceEntries,
  inspectSourceFiles,
  inspectUiSdk,
  listUiCodeFiles,
  NON_PRIMITIVE_COMPONENTS,
} from "./ui-sdk";

const REPO = join(import.meta.dir, "..", "..");
const TEST_FILE = /\.(?:test|spec)(?:-d)?\.[cm]?[jt]sx?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function plantRepo(files: Readonly<Record<string, string>>): string {
  const repo = mkdtempSync(join(tmpdir(), "sumdoor-ui-sdk-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  }
  return repo;
}

describe("UI SDK standardization gate (DZ-101, ADR 0029)", () => {
  test("[control:UI-SDK-MANIFESTS] manifests declare @ui-sdk/core and @ui-sdk/react with zero forbidden legacy UI packages", () => {
    expect(inspectManifests(REPO)).toEqual([]);

    const rootPkg: unknown = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
    const uiPkg: unknown = JSON.parse(readFileSync(join(REPO, "packages/ui/package.json"), "utf8"));

    const catalog =
      isRecord(rootPkg) && isRecord(rootPkg.workspaces) && isRecord(rootPkg.workspaces.catalog)
        ? rootPkg.workspaces.catalog
        : undefined;
    const uiDeps = isRecord(uiPkg) && isRecord(uiPkg.dependencies) ? uiPkg.dependencies : undefined;

    expect(typeof catalog?.["@ui-sdk/core"]).toBe("string");
    expect(typeof catalog?.["@ui-sdk/react"]).toBe("string");
    expect(uiDeps?.["@ui-sdk/core"]).toBe("catalog:");
    expect(uiDeps?.["@ui-sdk/react"]).toBe("catalog:");
  });

  test("[control:UI-SDK-PRIMITIVES] every interactive primitive in packages/ui/src/components wraps @ui-sdk/react or @ui-sdk/core and every allowlist entry exists", () => {
    expect(inspectSourceFiles(REPO)).toEqual([]);

    const files = listUiCodeFiles(REPO);
    expect(files).toEqual(
      expect.arrayContaining([
        "packages/ui/src/components/button.tsx",
        "apps/dashboard/src/components/theme-switch.tsx",
        "apps/website/src/app/page.tsx",
      ]),
    );

    const componentDir = join(REPO, "packages/ui/src/components");
    for (const file of NON_PRIMITIVE_COMPONENTS) {
      expect(existsSync(join(componentDir, file))).toBe(true);
    }

    const primitiveFiles = readdirSync(componentDir).filter(
      (name) =>
        name.endsWith(".tsx") && !TEST_FILE.test(name) && !NON_PRIMITIVE_COMPONENTS.has(name),
    );
    expect(primitiveFiles.length).toBeGreaterThanOrEqual(19);
  });

  test("[control:UI-SDK-LAYER] globals.css declares @layer ui-sdk before Tailwind and excludes @ui-sdk/core/web.css", () => {
    expect(inspectGlobalsCss(REPO)).toEqual([]);
  });

  test("[control:UI-SDK-CONTROLS] planted legacy packages, bare controls, asChild, hand-rolled widget roles, unbacked primitives, and bad layer order red the gate; hidden inputs pass", () => {
    const allowlistStubs = Object.fromEntries(
      [...NON_PRIMITIVE_COMPONENTS].map((name) => [
        `packages/ui/src/components/${name}`,
        "export const Stub = () => <span />;",
      ]),
    );
    const repo = plantRepo({
      ...allowlistStubs,
      "package.json": JSON.stringify({
        workspaces: {
          catalog: {
            "@ui-sdk/core": "0.1.0-beta.20",
            "@ui-sdk/react": "0.1.0-beta.20",
            "radix-ui": "1.0.0",
            sonner: "2.0.0",
            "tw-animate-css": "1.0.0",
          },
        },
        overrides: { "@radix-ui/react-dialog": "1.0.0" },
      }),
      "packages/ui/package.json": JSON.stringify({
        dependencies: {
          "@ui-sdk/core": "catalog:",
          "@ui-sdk/react": "catalog:",
          cmdk: "1.0.0",
        },
      }),
      "packages/ui/src/styles/globals.css": [
        '@import "tailwindcss";',
        "@layer ui-sdk;",
        '@import "@ui-sdk/core/web.css";',
      ].join("\n"),
      "packages/ui/src/components/planted-web-css.tsx": [
        'import "@ui-sdk/core/web.css";',
        "export const PlantedCss = () => <div />;",
      ].join("\n"),
      "apps/dashboard/src/planted-web-css.tsx": [
        'import "@ui-sdk/core/dist/web.css";',
        "export const Layout = () => <div />;",
      ].join("\n"),
      "packages/ui/src/components/planted-primitive.tsx": [
        'import { Dialog } from "radix-ui";',
        "export const Planted = () => <Dialog />;",
      ].join("\n"),
      "packages/ui/src/components/nested/unbacked.tsx": [
        "export const Unbacked = () => <span />;",
      ].join("\n"),
      "packages/ui/src/stories/planted.stories.tsx": [
        'export * from "@radix-ui/react-dialog";',
      ].join("\n"),
      "apps/dashboard/src/planted.tsx": [
        'import { toast } from "sonner";',
        "export function Planted() {",
        "  return (",
        "    <form>",
        '      <input type="hidden" name="next" value="/" />',
        '      <input type="text" name="bad" />',
        '      <label htmlFor="bad">Bad</label>',
        "      <select><option>One</option></select>",
        "      <textarea />",
        "      <dialog />",
        '      <button type="button" onClick={() => toast("hi")}>Hi</button>',
        '      <div role="dialog" />',
        '      <div role="status" />',
        "      <Trigger asChild><span /></Trigger>",
        "    </form>",
        "  );",
        "}",
      ].join("\n"),
    });
    try {
      expect(inspectUiSdk(repo)).toEqual([
        "package.json (overrides) forbidden package @radix-ui/react-dialog",
        "package.json (workspaces.catalog) forbidden package radix-ui",
        "package.json (workspaces.catalog) forbidden package sonner",
        "package.json (workspaces.catalog) forbidden package tw-animate-css",
        "packages/ui/package.json (dependencies) forbidden package cmdk",
        "apps/dashboard/src/planted-web-css.tsx:1 forbidden stylesheet @ui-sdk/core/dist/web.css",
        "apps/dashboard/src/planted.tsx:1 forbidden import sonner",
        "apps/dashboard/src/planted.tsx:10 bare native <dialog>",
        "apps/dashboard/src/planted.tsx:11 bare native <button>",
        'apps/dashboard/src/planted.tsx:12 hand-rolled ARIA widget role="dialog"',
        "apps/dashboard/src/planted.tsx:14 legacy asChild prop",
        "apps/dashboard/src/planted.tsx:6 bare native <input>",
        "apps/dashboard/src/planted.tsx:7 bare native <label>",
        "apps/dashboard/src/planted.tsx:8 bare native <select>",
        "apps/dashboard/src/planted.tsx:9 bare native <textarea>",
        "packages/ui/src/components/nested/unbacked.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/planted-primitive.tsx:1 forbidden import radix-ui",
        "packages/ui/src/components/planted-primitive.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/planted-web-css.tsx:1 forbidden stylesheet @ui-sdk/core/web.css",
        "packages/ui/src/components/planted-web-css.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/stories/planted.stories.tsx:1 forbidden import @radix-ui/react-dialog",
        'packages/ui/src/styles/globals.css: @layer ui-sdk; must appear before @import "tailwindcss";',
        "packages/ui/src/styles/globals.css: forbidden stylesheet @ui-sdk/core/web.css",
      ]);

      expect(
        inspectGlobalsCssText({
          path: "packages/ui/src/styles/globals.css",
          text: [
            "@layer ui-sdk;",
            '@import "tailwindcss";',
            '@import url("@ui-sdk/core/dist/web.css");',
          ].join("\n"),
        }),
      ).toEqual([
        "packages/ui/src/styles/globals.css: forbidden stylesheet @ui-sdk/core/dist/web.css",
      ]);

      const cssBypassRepo = plantRepo({
        "packages/ui/src/styles/globals.css": [
          '@import "tailwindcss" source("../");',
          "@layer ui-sdk;",
          '@IMPORT URL("@ui-sdk/core/web.css");',
          '@import "tw-animate-css";',
        ].join("\n"),
        "apps/dashboard/src/app/extra.css": [
          '@import "@ui-sdk/core/web.css";',
          '@import "tw-animate-css";',
        ].join("\n"),
      });
      try {
        expect(inspectGlobalsCss(cssBypassRepo)).toEqual([
          "apps/dashboard/src/app/extra.css: forbidden import tw-animate-css",
          "apps/dashboard/src/app/extra.css: forbidden stylesheet @ui-sdk/core/web.css",
          'packages/ui/src/styles/globals.css: @layer ui-sdk; must appear before @import "tailwindcss";',
          "packages/ui/src/styles/globals.css: forbidden import tw-animate-css",
          "packages/ui/src/styles/globals.css: forbidden stylesheet @ui-sdk/core/web.css",
        ]);
      } finally {
        rmSync(cssBypassRepo, { recursive: true, force: true });
      }

      expect(
        inspectSourceEntries([
          {
            path: "apps/dashboard/src/inputs.tsx",
            text: [
              "export function Inputs(props: { flag: boolean; kind: string; extra: Record<string, string> }) {",
              "  return (",
              "    <div>",
              '      <input type={"hidden"} name="ok-expr" />',
              '      <input type={`hidden`} name="ok-tpl" />',
              '      <input {...props.extra} type="hidden" />',
              '      <input type={props.flag && "hidden"} />',
              '      <input type={props.kind ?? "hidden"} />',
              '      <input type={props.flag ? "hidden" : props.kind} />',
              '      <input type="hidden" type="text" />',
              '      <input type="hidden" {...props.extra} />',
              "    </div>",
              "  );",
              "}",
            ].join("\n"),
          },
        ]),
      ).toEqual([
        "apps/dashboard/src/inputs.tsx:10 bare native <input>",
        "apps/dashboard/src/inputs.tsx:11 bare native <input>",
        "apps/dashboard/src/inputs.tsx:7 bare native <input>",
        "apps/dashboard/src/inputs.tsx:8 bare native <input>",
        "apps/dashboard/src/inputs.tsx:9 bare native <input>",
      ]);

      expect(
        inspectSourceEntries([
          {
            path: "packages/ui/src/components/type-only.tsx",
            text: [
              'import type { ButtonProps } from "@ui-sdk/react/button";',
              "export const Fake = (_p: ButtonProps) => <div />;",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/inline-type.tsx",
            text: [
              'import { type ButtonProps } from "@ui-sdk/react/button";',
              "export const Fake = (_p: ButtonProps) => <div />;",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/export-type.tsx",
            text: [
              'export { type ButtonProps } from "@ui-sdk/react/button";',
              "export const Fake = () => <div />;",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/export-all-type.tsx",
            text: [
              'export type * from "@ui-sdk/react/button";',
              "export const Fake = () => <div />;",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/side-effect.tsx",
            text: ['import "@ui-sdk/react/button";', "export const Fake = () => <div />;"].join(
              "\n",
            ),
          },
          {
            path: "packages/ui/src/components/unbacked.jsx",
            text: "export const FakeJsx = () => <div />;",
          },
          {
            path: "packages/ui/src/components/valid-mixed.tsx",
            text: [
              'import { Button, type ButtonProps } from "@ui-sdk/react/button";',
              "export const Real = (p: ButtonProps) => <Button {...p} />;",
            ].join("\n"),
          },
        ]),
      ).toEqual([
        "packages/ui/src/components/export-all-type.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/export-type.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/inline-type.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/side-effect.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/type-only.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/unbacked.jsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
      ]);

      expect(
        inspectSourceEntries([
          {
            path: "apps/dashboard/src/bypasses.tsx",
            text: [
              "export async function Bypasses() {",
              "  await import(`radix-ui`);",
              '  await import("@ui-sdk/core/web.css" as string);',
              "  require(`sonner`);",
              "  return (",
              "    <div>",
              '      <div role="dialog presentation" />',
              '      <div role=" tablist " />',
              '      <div role={"menu" as const} />',
              '      <div role={("checkbox")} />',
              '      <div role={"tooltip" satisfies string} />',
              "    </div>",
              "  );",
              "}",
            ].join("\n"),
          },
        ]),
      ).toEqual([
        'apps/dashboard/src/bypasses.tsx:10 hand-rolled ARIA widget role="checkbox"',
        'apps/dashboard/src/bypasses.tsx:11 hand-rolled ARIA widget role="tooltip"',
        "apps/dashboard/src/bypasses.tsx:2 forbidden import radix-ui",
        "apps/dashboard/src/bypasses.tsx:3 forbidden stylesheet @ui-sdk/core/web.css",
        "apps/dashboard/src/bypasses.tsx:4 forbidden require sonner",
        'apps/dashboard/src/bypasses.tsx:7 hand-rolled ARIA widget role="dialog"',
        'apps/dashboard/src/bypasses.tsx:8 hand-rolled ARIA widget role="tablist"',
        'apps/dashboard/src/bypasses.tsx:9 hand-rolled ARIA widget role="menu"',
      ]);

      expect(
        inspectSourceEntries([
          {
            path: "apps/dashboard/src/ts-bypasses.tsx",
            text: [
              'import legacyUi = require("radix-ui");',
              'type BadProps = import("sonner").ToasterProps;',
              'type BadCss = import("@ui-sdk/core/web.css");',
              "export async function TsBypasses(_a: typeof legacyUi, _b: BadProps, _c: BadCss) {",
              '  await import("radix-ui"!);',
              '  require("@ui-sdk/core/web.css"!);',
              '  return <div role={"dialog"!} />;',
              "}",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/fake-pkg-json.tsx",
            text: [
              'import pkg from "@ui-sdk/core/package.json";',
              "export const Fake = () => <span>{pkg.name}</span>;",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/fake-dynamic.tsx",
            text: [
              'export const load = () => import("@ui-sdk/react/button");',
              "export const Fake = () => <div />;",
            ].join("\n"),
          },
          {
            path: "packages/ui/src/components/fake-require.tsx",
            text: ['require("@ui-sdk/react/button");', "export const Fake = () => <div />;"].join(
              "\n",
            ),
          },
        ]),
      ).toEqual([
        "apps/dashboard/src/ts-bypasses.tsx:1 forbidden import radix-ui",
        "apps/dashboard/src/ts-bypasses.tsx:2 forbidden import sonner",
        "apps/dashboard/src/ts-bypasses.tsx:3 forbidden stylesheet @ui-sdk/core/web.css",
        "apps/dashboard/src/ts-bypasses.tsx:5 forbidden import radix-ui",
        "apps/dashboard/src/ts-bypasses.tsx:6 forbidden stylesheet @ui-sdk/core/web.css",
        'apps/dashboard/src/ts-bypasses.tsx:7 hand-rolled ARIA widget role="dialog"',
        "packages/ui/src/components/fake-dynamic.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/fake-pkg-json.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
        "packages/ui/src/components/fake-require.tsx:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core",
      ]);

      expect(
        inspectManifestEntries([
          {
            path: "package.json",
            data: {
              workspaces: {
                catalog: { "@ui-sdk/core": "0.1.0-beta.20" },
                catalogs: { legacy: { "radix-ui": "1.0.0" } },
              },
              resolutions: { sonner: "2.0.0" },
            },
          },
          {
            path: "packages/ui/package.json",
            data: { dependencies: { "@ui-sdk/core": "0.1.0-beta.20" } },
          },
        ]),
      ).toEqual([
        "package.json (resolutions) forbidden package sonner",
        "package.json (workspaces.catalog) missing required package @ui-sdk/react",
        "package.json (workspaces.catalogs.legacy) forbidden package radix-ui",
        "packages/ui/package.json (dependencies) missing catalog dependency @ui-sdk/core",
        "packages/ui/package.json (dependencies) missing catalog dependency @ui-sdk/react",
      ]);
      expect(inspectManifestEntries([])).toEqual([
        "package.json: missing manifest",
        "packages/ui/package.json: missing manifest",
      ]);
      expect(inspectAllowlistFiles(["button.tsx"])).toEqual(
        [...NON_PRIMITIVE_COMPONENTS]
          .sort()
          .map(
            (name) =>
              `packages/ui/src/components/${name}: missing allowlisted non-primitive component`,
          ),
      );

      const missingPinRepo = plantRepo({
        "package.json": JSON.stringify({
          workspaces: {
            catalog: { "@ui-sdk/core": "0.1.0-beta.20" },
            catalogs: { legacy: { "radix-ui": "1.0.0" } },
          },
          resolutions: { sonner: "2.0.0" },
        }),
        "packages/ui/package.json": JSON.stringify({
          dependencies: { "@ui-sdk/core": "0.1.0-beta.20" },
        }),
        "packages/ui/src/components/button.tsx": [
          'import { Button as UiButton } from "@ui-sdk/react/button";',
          "export const Button = () => <UiButton />;",
        ].join("\n"),
      });
      try {
        expect(inspectManifests(missingPinRepo)).toEqual([
          "package.json (resolutions) forbidden package sonner",
          "package.json (workspaces.catalog) missing required package @ui-sdk/react",
          "package.json (workspaces.catalogs.legacy) forbidden package radix-ui",
          "packages/ui/package.json (dependencies) missing catalog dependency @ui-sdk/core",
          "packages/ui/package.json (dependencies) missing catalog dependency @ui-sdk/react",
        ]);
        expect(inspectSourceFiles(missingPinRepo)).toEqual(
          [...NON_PRIMITIVE_COMPONENTS]
            .sort()
            .map(
              (name) =>
                `packages/ui/src/components/${name}: missing allowlisted non-primitive component`,
            ),
        );
      } finally {
        rmSync(missingPinRepo, { recursive: true, force: true });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
