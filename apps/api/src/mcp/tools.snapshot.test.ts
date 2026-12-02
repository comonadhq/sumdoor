import { describe, expect, test } from "bun:test";

import { loadDescriptors } from "@sumdoor/mcp";

import { snapshotTools, TOOLS_SNAPSHOT } from "./tools-snapshot";

describe("MCP tools snapshot (B05/S4) [control:MCP-snapshot]", () => {
  test("apps/api/src/mcp/tools.snapshot.json matches the live doors registry", async () => {
    const committed = loadDescriptors(JSON.parse(await Bun.file(TOOLS_SNAPSHOT).text()));
    expect(loadDescriptors(snapshotTools())).toEqual(committed);
  });
});
