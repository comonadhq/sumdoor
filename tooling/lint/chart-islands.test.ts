import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkChartIsland, scanChartIslands } from "./chart-islands";

const REPO_ROOT = join(import.meta.dir, "..", "..");

describe("chart-islands lint [control:chart-islands]", () => {
  test("accepts recharts and google maps inside 'use client' modules", () => {
    expect(
      checkChartIsland(
        "packages/ui/src/charts/chart-shell.tsx",
        `"use client";\nimport { BarChart } from "recharts";\nexport const X = () => <BarChart />;`,
      ),
    ).toEqual([]);
    expect(
      checkChartIsland(
        "apps/dashboard/src/components/trips/map.tsx",
        `"use client";\nimport { APIProvider } from "@vis.gl/react-google-maps";\nexport const M = () => <APIProvider apiKey="" />;`,
      ),
    ).toEqual([]);
  });

  test("rejects planted recharts and google maps imports without 'use client'", () => {
    expect(
      checkChartIsland(
        "apps/dashboard/src/app/page.tsx",
        `import { ResponsiveContainer } from "recharts";\nexport const P = () => <ResponsiveContainer />;`,
      ),
    ).toEqual(["recharts imported without a top-level 'use client' directive"]);
    expect(
      checkChartIsland(
        "apps/dashboard/src/components/trips/server-map.tsx",
        `import { Map as GoogleMap } from "@vis.gl/react-google-maps";\nexport const M = () => <GoogleMap />;`,
      ),
    ).toEqual(["@vis.gl/react-google-maps imported without a top-level 'use client' directive"]);
  });

  test("rejects 'use client' placed after an import statement or written as a template literal", () => {
    expect(
      checkChartIsland(
        "apps/dashboard/src/components/bad-order.tsx",
        `import { BarChart } from "recharts";\n"use client";\nexport const P = () => <BarChart />;`,
      ),
    ).toEqual(["recharts imported without a top-level 'use client' directive"]);
    expect(
      checkChartIsland(
        "apps/dashboard/src/components/bad-template.tsx",
        '`use client`;\nimport { BarChart } from "recharts";\nexport const P = () => <BarChart />;',
      ),
    ).toEqual(["recharts imported without a top-level 'use client' directive"]);
  });

  test("scans repository cleanly and fails on planted temp repo violations", () => {
    const repo = scanChartIslands(REPO_ROOT);
    expect(repo.files).toBeGreaterThan(0);
    expect(repo.problems).toEqual([]);

    const temp = mkdtempSync(join(tmpdir(), "sumdoor-chart-islands-"));
    try {
      for (const [rel, body] of Object.entries({
        "packages/ui/src/charts/ok.tsx": `"use client";\nimport { BarChart } from "recharts";\nexport const Ok = () => <BarChart />;`,
        "apps/dashboard/src/app/bad.tsx": `import { BarChart } from "recharts";\nexport const Bad = () => <BarChart />;`,
        "apps/website/src/app/page.tsx": `export const Home = () => <main />;`,
      })) {
        const full = join(temp, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, body);
      }
      const scanned = scanChartIslands(temp);
      expect(scanned.problems).toEqual([
        "apps/dashboard/src/app/bad.tsx: recharts imported without a top-level 'use client' directive",
      ]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
