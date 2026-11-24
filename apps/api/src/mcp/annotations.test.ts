import { describe, expect, test } from "bun:test";
import { buildRegistry } from "../api/registry";
import { mcpDescriptors } from "../api/translate";
import { appRouter } from "../trpc/routers/_app";

describe("MCP tool annotations agreement (B05/S4) [control:MCP-annotations]", () => {
  test("every descriptor's hints and confirm flag match its procedure .meta and query/mutation kind", () => {
    const doors = buildRegistry(appRouter);
    const descriptors = mcpDescriptors(doors);
    const doorsByPath = new Map(doors.map((door) => [door.path, door]));

    expect(descriptors.length).toBeGreaterThan(0);
    for (const descriptor of descriptors) {
      const door = doorsByPath.get(descriptor.operationId);
      expect(door).toBeDefined();
      if (door === undefined || door.mcp === null) continue;

      expect(descriptor.name).toBe(door.mcp.tool);
      expect(descriptor.scope).toBe(door.scope);
      expect(descriptor.annotations.readOnlyHint).toBe(door.mcp.readOnlyHint);
      expect(descriptor.annotations.destructiveHint).toBe(door.mcp.destructiveHint);
      expect(descriptor.annotations.idempotentHint).toBe(door.mcp.idempotentHint);
      expect(descriptor.confirm).toBe(door.mcp.confirm === true);
      expect(descriptor.annotations.destructiveHint).toBe(descriptor.confirm);

      if (door.type === "query") {
        expect(descriptor.annotations.readOnlyHint).toBe(true);
        expect(descriptor.annotations.destructiveHint).toBe(false);
      }
    }
  });
});
