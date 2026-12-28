import { describe, expect, test } from "bun:test";

import { loadDescriptors } from "@sumdoor/mcp";

import { buildRegistry } from "../api/registry";
import { openApiDocument } from "../api/translate";
import { appRouter } from "../trpc/routers/_app";
import { snapshotTools, TOOLS_SNAPSHOT } from "./tools-snapshot";

describe("MCP tools snapshot (B05/S4) [control:MCP-snapshot]", () => {
  test("categories_update describes which outflows a default change affects", () => {
    const update = snapshotTools().find((tool) => tool.name === "categories_update");
    expect(update?.description).toMatch(
      /Changing flowTypeDefault recomputes the Flow type .*unlocked outflows without an override in this Space/,
    );
  });

  test("MCP describes the Attachment choice in words and OpenAPI requires exactly one source", () => {
    const tools = snapshotTools();
    const attach = tools.find((tool) => tool.name === "transactions_attach");
    expect(attach?.description).toMatch(/exactly one of file .* and uploadPath/);
    const document = openApiDocument(buildRegistry(appRouter), "https://api.example.test");
    expect(document.openapi).toBe("3.1.0");
    expect(document.paths["/v1/transactions/{id}/attach"]?.post?.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: { oneOf: [{ required: ["file"] }, { required: ["uploadPath"] }] },
        },
      },
    });
    for (const keyword of ["oneOf", "anyOf", "allOf"]) {
      expect(
        tools.filter(({ inputSchema }) => keyword in inputSchema).map(({ name }) => name),
      ).toEqual([]);
    }
  });

  test("apps/api/src/mcp/tools.snapshot.json matches the live doors registry", async () => {
    const committed = loadDescriptors(JSON.parse(await Bun.file(TOOLS_SNAPSHOT).text()));
    expect(loadDescriptors(snapshotTools())).toEqual(committed);
  });
});
