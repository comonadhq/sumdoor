import { expect, test } from "bun:test";

import exceptions from "../../../../tooling/parity/opt-outs.snapshot.json";
import openapi from "../../../api/src/__snapshots__/openapi.json";
import tools from "../../../api/src/mcp/tools.snapshot.json";
import { readInventory } from "./inventory";

test("[control:S9-PUBLIC] every public operation has exactly one tool, including the recorded binary download", () => {
  const rows = readInventory(openapi, tools, exceptions);
  expect(rows).toHaveLength(95);
  expect(rows.filter((row) => !row.binary)).toHaveLength(94);
  expect(rows.filter((row) => row.binary).map((row) => row.name)).toEqual(["documents_download"]);
  expect(rows.map((row) => row.name).sort()).toEqual(tools.map((tool) => tool.name).sort());
  expect(rows).toContainEqual(
    expect.objectContaining({
      name: "reports_sankey",
      rest: "GET /v1/reports/sankey",
      scope: "reports.read",
      readOnly: true,
      confirm: false,
      destructive: false,
    }),
  );
  expect(rows).toContainEqual(
    expect.objectContaining({
      name: "duplicates_merge",
      rest: "POST /v1/duplicates/merge",
      scope: "transactions.write",
      readOnly: false,
      confirm: true,
      destructive: true,
    }),
  );
});

const sankey = openapi.paths["/v1/reports/sankey"].get;
function changeReport(changes: Record<string, unknown>) {
  return {
    ...openapi,
    paths: { ...openapi.paths, "/v1/reports/sankey": { get: { ...sankey, ...changes } } },
  };
}
function changeTool(changes: Record<string, unknown>) {
  return tools.map((tool) => (tool.name === "reports_sankey" ? { ...tool, ...changes } : tool));
}

test("[control:S9-REJECT] reject missing, malformed, unequal or duplicate snapshots", () => {
  for (const bad of [
    undefined,
    {},
    { ...openapi, paths: {} },
    changeReport({ operationId: undefined }),
    changeReport({ "x-sumdoor-scope": "" }),
    changeReport({ responses: {} }),
    changeReport({ operationId: "profile.get" }),
    changeReport({ "x-sumdoor-scope": "accounts.read" }),
  ]) {
    expect(() => readInventory(bad, tools, exceptions)).toThrow();
  }
  for (const bad of [
    undefined,
    [],
    tools.slice(1),
    [...tools, ...tools],
    changeTool({ name: "profile_get" }),
    changeTool({ annotations: {} }),
    changeTool({ confirm: true }),
    changeTool({ operationId: "reports.absent" }),
  ]) {
    expect(() => readInventory(openapi, bad, exceptions)).toThrow();
  }
  for (const bad of [
    null,
    {},
    { ...exceptions, planNone: ["unknown.read"] },
    { ...exceptions, preOnboarding: ["profile.update", "profile.update"] },
  ]) {
    expect(() => readInventory(openapi, tools, bad)).toThrow();
  }
  const paths = Object.fromEntries(
    Object.entries(openapi.paths).filter(([path]) => path !== "/v1/reports/sankey"),
  );
  expect(() => readInventory({ ...openapi, paths }, tools, exceptions)).toThrow(
    "missing from OpenAPI",
  );
});

test.each([
  ["developer.apiKeys.create", "developer_api_keys_create"],
  ["developer.apiKeys.updateDisabledTools", "developer_api_keys_update_disabled_tools"],
  ["notifications.send", "notifications_send"],
])(
  "[control:S9-PRIVATE] reject %s even if both public snapshots include it",
  (operationId, name) => {
    expect(() =>
      readInventory(changeReport({ operationId }), changeTool({ operationId, name }), exceptions),
    ).toThrow("Portal-only");
    expect(JSON.stringify([openapi, tools])).not.toContain(operationId);
    expect(tools.map((tool) => tool.name)).not.toContain(name);
  },
);

test("reject incomplete security information and malformed success schemas", () => {
  expect(() => readInventory({ ...openapi, security: [] }, tools, exceptions)).toThrow();
  expect(() =>
    readInventory(
      changeReport({
        responses: {
          ...sankey.responses,
          "200": { description: "Report", content: { "application/json": { schema: null } } },
        },
      }),
      tools,
      exceptions,
    ),
  ).toThrow();
});
