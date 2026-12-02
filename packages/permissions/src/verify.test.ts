import { describe, expect, test } from "bun:test";

import { PORTAL_ONLY, type PortalOnlyRow } from "./portal-only";
import { portalOnlyProblems } from "./verify";

const row = (procedure: PortalOnlyRow["procedure"], reason: string): PortalOnlyRow => ({
  procedure,
  kind: "portal_only",
  reason,
  lands: "B05",
});

describe("permissions:verify", () => {
  test("every PORTAL_ONLY row gives a reason and is listed once", () => {
    expect(portalOnlyProblems(PORTAL_ONLY)).toEqual([]);
  });

  test("names a row without a reason and a row listed twice [control:V-reason]", () => {
    const rows = [
      row("developer.*", "a reason"),
      row("oauth.*", "  "),
      row("developer.*", "again"),
    ];
    expect(portalOnlyProblems(rows)).toEqual([
      "oauth.*: the row gives no reason",
      "developer.*: the row is listed twice",
    ]);
  });
});
