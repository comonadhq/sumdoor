import { expect, test } from "bun:test";
import { checkDoors, type Door, doorDiagnostics, verdict } from "./doors";

const full: Door = {
  name: "profile.get",
  trpc: true,
  rest: true,
  mcp: true,
  cli: true,
  destructive: false,
  confirm: false,
  mutation: false,
  audit: false,
};
test("[control:doors-verdicts] missing surfaces and mounted portal Doors have distinct verdicts", () => {
  expect([
    verdict(full),
    verdict({
      ...full,
      rest: false,
      mcp: false,
      cli: false,
      portalReason: "credential management",
    }),
    verdict({ ...full, portalReason: "credential management" }),
    verdict({ ...full, mcp: false }),
    verdict({ ...full, cli: false }),
    verdict({ ...full, rest: false }),
  ]).toEqual(["all doors", "recorded", "forbidden door", "rest only", "no cli", "gap"]);
  expect(doorDiagnostics([{ ...full, destructive: true, mutation: true }])).toEqual([
    "profile.get: destructive Door lacks confirm",
    "profile.get: mutation lacks audit rung",
  ]);
  expect(doorDiagnostics([full])).toEqual([]);
});
test("[control:doors-advisory] absent registry reports future work and the command succeeds", () => {
  expect(checkDoors(new Map())).toEqual([
    "Door parity advisory until B05/S5: registry inventory not built",
  ]);
  const run = Bun.spawnSync([process.execPath, "tooling/parity/doors.ts"], {
    cwd: new URL("../..", import.meta.url).pathname,
  });
  expect({ code: run.exitCode, output: run.stdout.toString().trim() }).toEqual({
    code: 0,
    output: "pending: Door parity advisory until B05/S5: registry inventory not built",
  });
});
