import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CliCommandEntry } from "@sumdoor/cli/commands";
import type { PortalOnlyRow } from "@sumdoor/permissions/portal-only";

import {
  checkCurrentTree,
  evaluateCurrentTree,
  evaluateDoorParity,
  type ProcedureSummary,
} from "./doors";

function makeProc(
  overrides: Partial<ProcedureSummary> & { readonly path: string },
): ProcedureSummary {
  return {
    type: "query",
    hasRest: true,
    restMethod: "GET",
    restPath: "/items",
    restBinary: false,
    hasMcp: true,
    mcpTool: "items_list",
    scope: "profile.read",
    destructiveHint: false,
    confirm: false,
    preOnboarding: false,
    deletionGrace: false,
    transactionalRung: true,
    ...overrides,
  };
}

describe("[control:B05-PARITY-DOORS] strict four-door parity gate (ADR 0006 D7, D9)", () => {
  test("real tree has 0 gaps, 0 no cli, up-to-date report.md, and exact preOnboarding snapshot", () => {
    expect(checkCurrentTree()).toEqual([]);
    const result = evaluateCurrentTree();
    expect(result.counts["all doors"]).toBeGreaterThanOrEqual(3);
    expect(result.counts.recorded).toBeGreaterThanOrEqual(5);
    expect(result.counts["rest only"]).toBe(0);
    expect(result.counts["no cli"]).toBe(0);
    expect(result.counts["forbidden door"]).toBe(0);
    expect(result.counts.gap).toBe(0);
    expect(result.optOuts.preOnboarding).toEqual(["profile.update"]);
  });

  test("classifies every ADR 0006 D9 verdict including fatal rest only, no cli, forbidden door, and gap", () => {
    const portalOnly: readonly PortalOnlyRow[] = [
      {
        procedure: "developer.*",
        kind: "portal_only",
        reason: "browser only",
        lands: "B05",
      },
      {
        procedure: "documents.download",
        kind: "binary_deviation",
        reason: "REST streams bytes; other doors return signed URL",
        lands: "B19",
      },
      {
        procedure: "forbidden.leaked",
        kind: "portal_only",
        reason: "must never mount",
        lands: "B05",
      },
    ];
    const cliCommands: readonly CliCommandEntry[] = [
      {
        operationId: "profile.get",
        command: "profile get",
        method: "GET",
        path: "/profile",
        scope: "profile.read",
      },
      {
        operationId: "documents.download",
        command: "documents download",
        method: "GET",
        path: "/documents/{id}/download",
        scope: "documents.read",
      },
    ];
    const result = evaluateDoorParity({
      portalOnly,
      cliCommands,
      procedures: [
        makeProc({ path: "profile.get", restPath: "/profile", mcpTool: "profile_get" }),
        makeProc({
          path: "developer.apiKeys.list",
          hasRest: false,
          hasMcp: false,
          restMethod: undefined,
          restPath: undefined,
          mcpTool: undefined,
        }),
        makeProc({
          path: "documents.download",
          restPath: "/documents/{id}/download",
          restBinary: true,
          mcpTool: "documents_download",
          scope: "documents.read",
        }),
        makeProc({ path: "items.restOnly", hasMcp: false, mcpTool: undefined }),
        makeProc({ path: "items.noCli", restPath: "/items/nocli", mcpTool: "items_no_cli" }),
        makeProc({
          path: "forbidden.leaked",
          restPath: "/forbidden",
          mcpTool: "forbidden_leaked",
        }),
        makeProc({
          path: "orphan.unlisted",
          hasRest: false,
          hasMcp: false,
          restMethod: undefined,
          restPath: undefined,
          mcpTool: undefined,
        }),
      ],
    });

    const verdictByPath = Object.fromEntries(
      result.rows.map((row) => [row.procedure, row.verdict]),
    );
    expect(verdictByPath).toEqual({
      "profile.get": "all doors",
      "developer.apiKeys.list": "recorded",
      "documents.download": "recorded",
      "items.restOnly": "rest only",
      "items.noCli": "no cli",
      "forbidden.leaked": "forbidden door",
      "orphan.unlisted": "gap",
    });
    expect(result.counts).toEqual({
      "all doors": 1,
      recorded: 2,
      "rest only": 1,
      "no cli": 1,
      "forbidden door": 1,
      gap: 1,
    });
    expect(result.problems).toHaveLength(4);
  });

  test("rejects I13 static violations (destructive without confirm, non-transactional mutation) and CLI route drift", () => {
    const result = evaluateDoorParity({
      portalOnly: [],
      cliCommands: [
        {
          operationId: "items.delete",
          command: "items delete",
          method: "POST",
          path: "/wrong",
          scope: "profile.read",
        },
      ],
      procedures: [
        makeProc({
          path: "items.delete",
          type: "mutation",
          restMethod: "DELETE",
          restPath: "/items/{id}",
          mcpTool: "items_delete",
          scope: "profile.write",
          destructiveHint: true,
          confirm: false,
          transactionalRung: false,
        }),
      ],
    });
    expect(result.problems.some((p) => p.includes("destructiveHint requires confirm"))).toBe(true);
    expect(result.problems.some((p) => p.includes("not built on a transactional rung"))).toBe(true);
    expect(result.problems.some((p) => p.includes("disagrees with REST"))).toBe(true);
    expect(result.problems.some((p) => p.includes("disagrees with door scope"))).toBe(true);
  });

  test("rejects a CLI command whose confirm differs from the Door, in both directions", () => {
    const remove: CliCommandEntry = {
      operationId: "items.delete",
      command: "items delete",
      method: "DELETE",
      path: "/items/{id}",
      scope: "profile.write",
    };
    const problemsOf = (cliConfirm: boolean | undefined, confirm: boolean) =>
      evaluateDoorParity({
        portalOnly: [],
        cliCommands: [cliConfirm === undefined ? remove : { ...remove, confirm: cliConfirm }],
        procedures: [
          makeProc({
            path: "items.delete",
            type: "mutation",
            restMethod: "DELETE",
            restPath: "/items/{id}",
            scope: "profile.write",
            destructiveHint: confirm,
            confirm,
          }),
        ],
      }).problems;
    const differs = "items.delete: CLI command items delete and the Door disagree on confirm";
    expect([
      problemsOf(true, true),
      problemsOf(undefined, false),
      problemsOf(undefined, true),
      problemsOf(true, false),
    ]).toEqual([[], [], [differs], [differs]]);
  });

  test("checkCurrentTree flags 0-byte report/opt-outs snapshots and reports missing commands.json without throwing", () => {
    const dir = mkdtempSync(join(tmpdir(), "sumdoor-parity-empty-"));
    try {
      const emptyReport = join(dir, "report.md");
      const emptyOptOuts = join(dir, "opt-outs.snapshot.json");
      const missingCommands = join(dir, "missing-commands.json");
      writeFileSync(emptyReport, "");
      writeFileSync(emptyOptOuts, "");

      const problems = checkCurrentTree({
        cliSnapshotPath: missingCommands,
        reportPath: emptyReport,
        optOutsSnapshotPath: emptyOptOuts,
      });
      expect(problems.some((p) => p.includes("commands.json is missing"))).toBe(true);
      expect(problems.some((p) => p.includes("report.md is stale"))).toBe(true);
      expect(problems.some((p) => p.includes("opt-outs.snapshot.json is stale"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("prefers exact PORTAL_ONLY rows and longer wildcard prefixes over earlier broad wildcards", () => {
    const result = evaluateDoorParity({
      portalOnly: [
        {
          procedure: "billing.*",
          kind: "portal_only",
          reason: "checkout browser only",
          lands: "B30",
        },
        {
          procedure: "billing.invoice.download",
          kind: "binary_deviation",
          reason: "REST streams PDF bytes; other doors return signed URL",
          lands: "B30",
        },
        {
          procedure: "billing.invoice.*",
          kind: "portal_only",
          reason: "invoice portal",
          lands: "B30",
        },
      ],
      cliCommands: [
        {
          operationId: "billing.invoice.download",
          command: "billing invoice download",
          method: "GET",
          path: "/billing/invoices/{id}/download",
          scope: "billing.read",
        },
      ],
      procedures: [
        makeProc({
          path: "billing.invoice.download",
          restMethod: "GET",
          restPath: "/billing/invoices/{id}/download",
          restBinary: true,
          mcpTool: "billing_invoice_download",
          scope: "billing.read",
        }),
        makeProc({
          path: "billing.invoice.preview",
          hasRest: false,
          hasMcp: false,
          restMethod: undefined,
          restPath: undefined,
          mcpTool: undefined,
        }),
      ],
    });

    const downloadRow = result.rows.find((r) => r.procedure === "billing.invoice.download");
    const previewRow = result.rows.find((r) => r.procedure === "billing.invoice.preview");
    expect(downloadRow?.verdict).toBe("recorded");
    expect(downloadRow?.reason).toContain("binary_deviation");
    expect(previewRow?.reason).toContain("invoice portal");
    expect(result.problems).toEqual([]);
  });

  test("rejects duplicate CLI command strings and enforces rest.binary <-> binary_deviation alignment", () => {
    const result = evaluateDoorParity({
      portalOnly: [
        {
          procedure: "files.download",
          kind: "binary_deviation",
          reason: "REST streams binary bytes",
          lands: "B19",
        },
      ],
      cliCommands: [
        {
          operationId: "files.download",
          command: "files get",
          method: "GET",
          path: "/files/{id}",
          scope: "profile.read",
        },
        {
          operationId: "files.export",
          command: "files get",
          method: "GET",
          path: "/files/export",
          scope: "profile.read",
        },
      ],
      procedures: [
        makeProc({
          path: "files.download",
          restPath: "/files/{id}",
          mcpTool: "files_download",
          restBinary: false,
        }),
        makeProc({
          path: "files.export",
          restPath: "/files/export",
          mcpTool: "files_export",
          restBinary: true,
        }),
      ],
    });

    expect(result.problems.some((p) => p.includes('duplicate CLI command "files get"'))).toBe(true);
    expect(result.rows.find((r) => r.procedure === "files.download")?.verdict).toBe("gap");
    expect(result.rows.find((r) => r.procedure === "files.export")?.verdict).toBe("gap");
  });
});
