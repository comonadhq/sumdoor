import { expect, test } from "bun:test";
import { checkModels } from "./model-ids";

test("[control:model-retired] date-suffixed model selection fails", async () => {
  expect(
    (
      await checkModels(
        new Map([["apps/api/src/probe.ts", 'const model = "claude-3-haiku-20240307";']]),
      )
    ).diagnostics,
  ).toEqual(["apps/api/src/probe.ts: refused model id claude-3-haiku-20240307"]);
});
test("[control:model-refusals] covered models, unsupported APIs, tools and raw Gateway options fail", async () => {
  const result = await checkModels(
    new Map([
      [
        "apps/api/src/probe.ts",
        `
    const covered = "claude-fable-probe";
    const other = "claude-mythos-probe";
    fetch("/v1/messages/batches");
    client.files.create({});
    const tool = {type: "code_execution_20250101"};
    const opts = {providerOptions: {gateway: {zeroDataRetention: false}}};
  `,
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/api/src/probe.ts: refused model id claude-fable-probe",
    "apps/api/src/probe.ts: refused model id claude-mythos-probe",
    "apps/api/src/probe.ts: refused model API or tool /v1/messages/batches",
    "apps/api/src/probe.ts: refused model API client.files.create",
    "apps/api/src/probe.ts: refused model API or tool code_execution_20250101",
    "apps/api/src/probe.ts: providerOptions.gateway must call gatewayOptions()",
  ]);
});
test("[control:gateway-positive] governed defaults and the constrained Gateway helper pass", async () => {
  const accepted = `const model = process.env.NECH_MODEL_FAST ?? "anthropic/claude-haiku-5.5";
  function gatewayOptions() {return {only:["anthropic"], zeroDataRetention:true};}
  const opts = {providerOptions: {gateway: gatewayOptions()}};`;
  expect((await checkModels(new Map([["apps/api/src/probe.ts", accepted]]))).diagnostics).toEqual(
    [],
  );
  expect(
    (
      await checkModels(
        new Map([
          [
            "apps/api/src/probe.ts",
            accepted.replace("zeroDataRetention:true", "zeroDataRetention:false"),
          ],
        ]),
      )
    ).diagnostics,
  ).toEqual([
    "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and only Anthropic",
  ]);
});
test("[control:gateway-arrow] arrow helpers cannot remove Gateway privacy restrictions", async () => {
  const result = await checkModels(
    new Map([
      [
        "apps/api/src/probe.ts",
        'export const gatewayOptions = () => ({zeroDataRetention:false,only:["openai"]}); const opts={providerOptions:{gateway:gatewayOptions()}};',
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and only Anthropic",
  ]);
});
