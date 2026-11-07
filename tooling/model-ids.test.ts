import { expect, test } from "bun:test";
import { checkEnvironment } from "./env-inventory";
import { checkModels } from "./model-ids";
import { gateExit } from "./source";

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
  function gatewayOptions() {return {gateway:{only:["anthropic"], zeroDataRetention:true}};}
  const opts = {providerOptions: gatewayOptions()};`;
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
    "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and permitted Anthropic routes",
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
    "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and permitted Anthropic routes",
  ]);
});
test("[control:model-selection] runtime model selection cannot come from an arbitrary expression", async () => {
  expect(
    (await checkModels(new Map([["apps/api/src/probe.ts", "gateway(request.model);"]])))
      .diagnostics,
  ).toEqual([
    "apps/api/src/probe.ts: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART",
  ]);
});
test("[control:model-config] retired configuration ids and indirect raw Gateway objects fail", async () => {
  const result = await checkModels(
    new Map([
      ["apps/api/fly.toml", '[env]\nNECH_MODEL_FAST = "claude-3-haiku-20240307"'],
      [
        "apps/api/src/probe.ts",
        'const raw = {gateway: {zeroDataRetention:false}}; const options = {providerOptions:raw}; const tool = "bash_code_execution_20250101";',
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/api/fly.toml: refused model id claude-3-haiku-20240307",
    "apps/api/src/probe.ts: providerOptions.gateway must call gatewayOptions()",
    "apps/api/src/probe.ts: refused model API or tool bash_code_execution_20250101",
  ]);
});
test("[control:model-alias] renaming the Gateway import retains governed model selection", async () => {
  expect(
    (
      await checkModels(
        new Map([
          ["apps/api/src/probe.ts", 'import {gateway as choose} from "ai"; choose(request.model);'],
        ]),
      )
    ).diagnostics,
  ).toEqual([
    "apps/api/src/probe.ts: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART",
  ]);
});
test("[control:gateway-override] helper spreads cannot override privacy constraints", async () => {
  expect(
    (
      await checkModels(
        new Map([
          [
            "apps/api/src/probe.ts",
            'function gatewayOptions(extra: Record<string,unknown>) {return {gateway:{only:["anthropic"],zeroDataRetention:true,...extra}};}',
          ],
        ]),
      )
    ).diagnostics,
  ).toEqual([
    "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and permitted Anthropic routes",
  ]);
});
test("[control:model-fallback] every reachable nullish operand keeps the model policy", async () => {
  for (const source of [
    'gateway(process.env.NECH_MODEL_FAST ?? "openai/gpt-5");',
    "gateway(process.env.NECH_MODEL_FAST ?? request.model);",
  ])
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual([
      "apps/api/src/probe.ts: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART",
    ]);
  for (const source of [
    'gateway(process.env.NECH_MODEL_FAST ?? "anthropic/claude-haiku-5.5");',
    'gateway(process.env.NECH_MODEL_FAST ?? ("anthropic/claude-haiku-5.5" as const));',
  ])
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual(
      [],
    );
});
test("[control:model-scope] unrelated declarations cannot govern a shadowed model", async () => {
  const declaration = 'const model = process.env.NECH_MODEL_FAST ?? "anthropic/claude-haiku-5.5";';
  for (const source of [
    `${declaration} function choose(model:string){ return gateway(model); }`,
    `${declaration} { const model = request.model; gateway(model); }`,
  ])
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual([
      "apps/api/src/probe.ts: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART",
    ]);
  expect(
    (
      await checkModels(
        new Map([
          [
            "apps/api/src/probe.ts",
            `${declaration} function choose(){ const selected = model; return gateway(selected); }`,
          ],
        ]),
      )
    ).diagnostics,
  ).toEqual([]);
});
test("[control:gateway-routes] the effective helper permits only the declared Anthropic route subset", async () => {
  for (const routes of [["anthropic"], ["claudeaws"], ["anthropic", "claudeaws"]]) {
    const source = `function gatewayOptions(){ return {gateway:{zeroDataRetention:true,only:${JSON.stringify(routes)}}} as const; }`;
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual(
      [],
    );
  }
  for (const routes of [["openai"], []]) {
    const source = `function gatewayOptions(){ return {gateway:{zeroDataRetention:true,only:${JSON.stringify(routes)}}}; }`;
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual([
      "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and permitted Anthropic routes",
    ]);
  }
});

test("[control:gateway-completion] helper returns belong to the helper and cover every normal completion", async () => {
  const wrapper = '{gateway:{zeroDataRetention:true,only:["anthropic"]}}';
  for (const body of [
    `if(skip)return; return ${wrapper};`,
    `if(skip)return ${wrapper};`,
    `function nested(){return ${wrapper};}`,
    `while(skip){return ${wrapper};}`,
    `try{return ${wrapper};}finally{return;}`,
  ]) {
    expect(
      (
        await checkModels(
          new Map([["apps/api/src/probe.ts", `function gatewayOptions(skip){${body}}`]]),
        )
      ).diagnostics,
    ).toEqual([
      "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and permitted Anthropic routes",
      ...(body.startsWith("function nested")
        ? ["apps/api/src/probe.ts: providerOptions.gateway must call gatewayOptions()"]
        : []),
    ]);
  }
  for (const body of [
    `if(skip)return ${wrapper}; else return ${wrapper};`,
    `if(skip)throw Error(); return ${wrapper};`,
    `function nested(){return undefined;} return ${wrapper};`,
  ]) {
    expect(
      (
        await checkModels(
          new Map([["apps/api/src/probe.ts", `function gatewayOptions(skip){${body}}`]]),
        )
      ).diagnostics,
    ).toEqual([]);
  }
});

test("[control:gateway-expression] concise helpers pass while asynchronous and generator helpers remain unsupported", async () => {
  const wrapper = '{gateway:{zeroDataRetention:true,only:["anthropic"]}}';
  expect(
    (
      await checkModels(
        new Map([["apps/api/src/probe.ts", `const gatewayOptions=()=>(${wrapper});`]]),
      )
    ).diagnostics,
  ).toEqual([]);
  for (const signature of ["async function gatewayOptions()", "function* gatewayOptions()"]) {
    expect(
      (await checkModels(new Map([["apps/api/src/probe.ts", `${signature}{return ${wrapper};}`]])))
        .diagnostics,
    ).toEqual([
      "apps/api/src/probe.ts: gatewayOptions must require zeroDataRetention and permitted Anthropic routes",
    ]);
  }
});

test("[control:model-receiver] only authentic lexical environment receivers grant model origin", async () => {
  for (const source of [
    'const source={NECH_MODEL_FAST:"openai/gpt-5"}; gateway(source.NECH_MODEL_FAST);',
    "function choose(source){return gateway(source.NECH_MODEL_FAST);}",
    "const env=process.env; function choose(env){return gateway(env.NECH_MODEL_FAST);}",
    'const source=process.env; { const source={NECH_MODEL_FAST:"foreign"}; gateway(source.NECH_MODEL_FAST); }',
    "function choose(process){return gateway(process.env.NECH_MODEL_FAST);}",
    'import process from "./fake"; gateway(process.env.NECH_MODEL_FAST);',
    "gateway(load().NECH_MODEL_FAST);",
  ]) {
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual([
      "apps/api/src/probe.ts: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART",
    ]);
  }
  for (const source of [
    "gateway(Bun.env.NECH_MODEL_SMART);",
    'const source=process.env; const copied=source; gateway(copied["NECH_MODEL_FAST"]);',
    "gateway(globalThis.process.env.NECH_MODEL_FAST);",
  ])
    expect((await checkModels(new Map([["apps/api/src/probe.ts", source]]))).diagnostics).toEqual(
      [],
    );
});

test("[control:gateway-wrappers] helper discovery and ownership share transparent wrappers", async () => {
  const path = "apps/api/src/probe.ts";
  const wrapper = '{gateway:{zeroDataRetention:true,only:["anthropic"]}}';
  for (const wrap of [
    (value: string) => `(${value})`,
    (value: string) => `((${value}) satisfies (()=>unknown))`,
  ]) {
    for (const [body, expected] of [
      [
        "undefined",
        [`${path}: gatewayOptions must require zeroDataRetention and permitted Anthropic routes`],
      ],
      [`(${wrapper})`, []],
    ] as const) {
      const report = await checkModels(
        new Map([[path, `const gatewayOptions=${wrap(`()=>${body}`)};`]]),
      );
      expect(report).toEqual({ diagnostics: expected, pending: [] });
    }
  }
});

test("[control:model-lexical] imported and shadowed roots cannot grant builtin origin", async () => {
  const path = "apps/api/src/probe.ts";
  for (const [source, diagnostics] of [
    [
      'import process = require("./fake"); gateway(process.env.NECH_MODEL_FAST);',
      [`${path}: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART`],
    ],
    [
      "function run(values){for(const process of values){gateway(process.env.NECH_MODEL_FAST);}}",
      [`${path}: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART`],
    ],
    [
      "function run(values){for(const process of values){} gateway(process.env.NECH_MODEL_FAST);}",
      [],
    ],
  ] as const) {
    expect(await checkModels(new Map([[path, source]]))).toEqual({ diagnostics, pending: [] });
  }
});

test("[control:gateway-binding-lifetime] a replaced helper cannot retain definition authority", async () => {
  const path = "apps/api/src/probe.ts";
  const definition =
    'let gatewayOptions:()=>Record<string,unknown>=()=>({gateway:{zeroDataRetention:true,only:["anthropic"]}});';
  expect(
    (
      await checkModels(
        new Map([[path, `${definition} gatewayOptions=()=>({}); gatewayOptions();`]]),
      )
    ).diagnostics,
  ).toEqual([`${path}: gatewayOptions must not be reassigned`]);
  expect(
    (await checkModels(new Map([[path, `${definition} gatewayOptions();`]]))).diagnostics,
  ).toEqual([]);
  const shadow =
    "function use(gatewayOptions:()=>Record<string,unknown>){gatewayOptions=()=>({});return gatewayOptions();}";
  expect((await checkModels(new Map([[path, `${definition} ${shadow}`]]))).diagnostics).toEqual([]);
});

test("[control:model-call-discovery] unsupported callee wrappers cannot hide governed calls", async () => {
  const path = "apps/api/src/probe.ts";
  for (const [source, diagnostics] of [
    [
      "gateway!(request.model);",
      [`${path}: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART`],
    ],
    ["client.files!.create({});", [`${path}: refused model API client.files.create`]],
    ["gateway(process.env.NECH_MODEL_FAST);", []],
  ] as const) {
    expect((await checkModels(new Map([[path, source]]))).diagnostics).toEqual(diagnostics);
  }
});

test("[control:model-production-closure] imported fixture bodies retain current model refusals", async () => {
  const files = new Map([
    ["apps/api/src/probe.ts", 'import {model} from "./__fixtures__/helper"; console.log(model);'],
    ["apps/api/src/__fixtures__/helper.ts", 'export const model="claude-3-haiku-20240307";'],
  ]);
  expect((await checkModels(files)).diagnostics).toEqual([
    "apps/api/src/__fixtures__/helper.ts: refused model id claude-3-haiku-20240307",
  ]);
  files.set("apps/api/src/probe.ts", 'export const marker="unrelated";');
  expect((await checkModels(files)).diagnostics).toEqual([]);
});

test("[control:model-analysis-context] policy roots do not discard root alias configuration", async () => {
  const entry = "apps/api/src/probe.ts";
  const helper = "apps/api/src/helper.test.ts";
  for (const [config, specifier, model, refused] of [
    ["tsconfig.json", "@selected", "claude-3-haiku-20240307", true],
    ["apps/api/tsconfig.json", "@selected", "claude-3-haiku-20240307", true],
    ["tsconfig.json", "./helper.test.ts", "claude-3-haiku-20240307", true],
    ["tsconfig.json", "@selected", "SYNTHETIC_ALLOWED_MARKER", false],
  ] as const) {
    const target =
      config === "tsconfig.json" ? "./apps/api/src/helper.test.ts" : "./src/helper.test.ts";
    const files = new Map([
      [entry, `import {value} from '${specifier}'; console.log(value);`],
      [helper, `export const value='${model}';`],
      [config, JSON.stringify({ compilerOptions: { paths: { "@selected": [target] } } })],
      ["tooling/unrelated.ts", 'export const model="claude-3-haiku-20240307";'],
    ]);
    expect((await checkModels(files)).diagnostics).toEqual(
      refused ? [`${helper}: refused model id claude-3-haiku-20240307`] : [],
    );
  }
});

test("[control:gateway-property-keys] computed Gateway members retain the privacy refusal", async () => {
  const raw = '{zeroDataRetention:false,only:["openai"]}';
  const refusal = "providerOptions.gateway must call gatewayOptions()";
  const unknown = "providerOptions must use statically known string keys";
  for (const [source, reason] of [
    [`export const providerOptions={gateway:${raw}};`, refusal],
    [`export const providerOptions={"gateway":${raw}};`, refusal],
    [`export const providerOptions={["gateway"]:${raw}};`, refusal],
    [`export const providerOptions={[("gateway" as const)]:${raw}};`, refusal],
    [
      'export const providerOptions={[`gateway`]:{zeroDataRetention:false,only:["openai"]}};',
      refusal,
    ],
    [
      `const first="gateway"; const selected=first; export const providerOptions={[selected]:${raw}};`,
      refusal,
    ],
    [`const gateway=${raw}; export const providerOptions={gateway};`, refusal],
    [`export const providerOptions={get ["gateway"](){return ${raw};}};`, refusal],
    [`export const providerOptions={["gateway"](){return ${raw};}};`, refusal],
    [
      `export function prepare(key:string){const providerOptions={[key]:${raw}};return providerOptions;}`,
      unknown,
    ],
    [
      `const options:{providerOptions?:unknown}={};export function prepare(key:string){options.providerOptions={[key]:${raw}};}`,
      unknown,
    ],
    [
      `const key="cache";export function prepare(key:string){return {providerOptions:{[key]:${raw}}};}`,
      unknown,
    ],
    [`export function prepare(key:string){return {providerOptions:{[key]:${raw}}};}`, unknown],
    ["export function cache(key:string){return {[key]:{enabled:false}};}", undefined],
    ['export const options={["cache"]:{enabled:false}};', undefined],
    [
      'function gatewayOptions(){return {gateway:{zeroDataRetention:true,only:["anthropic"]}};} export const providerOptions=gatewayOptions();',
      undefined,
    ],
  ] as const) {
    const report = await checkModels(new Map([["apps/api/src/privacy-probe.ts", source]]));
    expect(report).toEqual({
      diagnostics: reason === undefined ? [] : [`apps/api/src/privacy-probe.ts: ${reason}`],
      pending: [],
    });
    expect(gateExit(report)).toBe(reason === undefined ? 0 : 1);
  }
});

test("[control:gateway-assignment-keys] direct privacy assignments share bounded key resolution", async () => {
  const raw = '{zeroDataRetention:false,only:["openai"]}';
  const unknown = "providerOptions must use statically known string keys";
  const refused = "providerOptions.gateway must call gatewayOptions()";
  for (const [source, reason] of [
    [
      `const options:{providerOptions?:unknown}={};export function prepare(key:string){options.providerOptions={[key]:${raw}};}`,
      unknown,
    ],
    [
      `const selected="providerOptions";const options:{providerOptions?:unknown}={};export function prepare(key:string){options[selected]={[key]:${raw}};}`,
      unknown,
    ],
    [
      `const first="providerOptions";const selected=first;const options:{providerOptions?:unknown}={};export function prepare(key:string){options[(selected)]={[key]:${raw}};}`,
      unknown,
    ],
    [
      `const selected="providerOptions";const options:{providerOptions?:unknown}={};export function prepare(key:string){options[selected]??={[key]:${raw}};}`,
      unknown,
    ],
    [
      `const selected="providerOptions";const slot="gateway";const options:{providerOptions:{gateway?:unknown}}={providerOptions:{}};options[selected][slot]=${raw};`,
      refused,
    ],
    [
      `const selected="providerOptions";const options:{providerOptions:Record<string,unknown>}={providerOptions:{}};export function prepare(key:string){options[selected][key]=${raw};}`,
      unknown,
    ],
    [
      'const selected="cache";const options:{cache?:unknown}={};export function prepare(key:string){options[selected]={[key]:{enabled:false}};}',
      undefined,
    ],
    [
      'const selected="providerOptions";const slot="cache";const options:{providerOptions:Record<string,unknown>}={providerOptions:{}};options[selected][slot]={enabled:false};',
      undefined,
    ],
    [
      'function gatewayOptions(){return {gateway:{zeroDataRetention:true,only:["anthropic"]}};}const selected="providerOptions";const options:{providerOptions?:unknown}={};options[selected]=gatewayOptions();',
      undefined,
    ],
  ] as const) {
    const report = await checkModels(new Map([["apps/api/src/privacy-probe.ts", source]]));
    expect(report).toEqual({
      diagnostics: reason === undefined ? [] : [`apps/api/src/privacy-probe.ts: ${reason}`],
      pending: [],
    });
    expect(gateExit(report)).toBe(reason === undefined ? 0 : 1);
  }
});

test("[control:gateway-binary-operators] privacy write checks preserve pure comparisons and reads", async () => {
  const prefix =
    'function gatewayOptions(){return {gateway:{zeroDataRetention:true,only:["anthropic"]}};}const options:{providerOptions:Record<string,unknown>}={providerOptions:gatewayOptions()};const owner="providerOptions";const key="gateway";';
  const refusal =
    "apps/api/src/privacy-probe.ts: providerOptions.gateway must call gatewayOptions()";
  for (const [operation, diagnostics] of [
    ["const same=options.providerOptions.gateway===options.providerOptions.gateway;", []],
    ["const same=options[owner][key]===options[owner][key];", []],
    ["const value=options[owner][key]??null;", []],
    ['options[owner][key]={zeroDataRetention:false,only:["openai"]};', [refusal]],
    ["options[owner][key]=gatewayOptions();", []],
  ] as const) {
    const report = await checkModels(
      new Map([["apps/api/src/privacy-probe.ts", prefix + operation]]),
    );
    expect(report).toEqual({ diagnostics: [...diagnostics], pending: [] });
    expect(gateExit(report)).toBe(diagnostics.length === 0 ? 0 : 1);
  }
});

test("[control:gateway-identifier-targets] identifier owners retain direct assignment and mutation policy", async () => {
  const raw = '{zeroDataRetention:false,only:["openai"]}';
  const helper =
    'function gatewayOptions(){return {gateway:{zeroDataRetention:true,only:["anthropic"]}};}';
  const unknown = "providerOptions must use statically known string keys";
  const refused = "providerOptions.gateway must call gatewayOptions()";
  for (const [source, reason] of [
    [
      `function prepare(key:string){let providerOptions:Record<string,unknown>;providerOptions={[key]:${raw}};return providerOptions;}`,
      unknown,
    ],
    [
      `function prepare(key:string){let providerOptions:Record<string,unknown>;(providerOptions)={[key]:${raw}};return providerOptions;}`,
      unknown,
    ],
    [
      `let providerOptions:Record<string,unknown>={};export function update(key:string){providerOptions[key]=${raw};}`,
      unknown,
    ],
    [`let providerOptions:Record<string,unknown>={};providerOptions.gateway=${raw};`, refused],
    [
      helper +
        "let providerOptions:Record<string,unknown>={};providerOptions.gateway=gatewayOptions();",
      undefined,
    ],
    [
      "function prepare(key:string){let cache:Record<string,unknown>;cache={[key]:{enabled:false}};return cache;}",
      undefined,
    ],
    [
      helper +
        "const providerOptions:Record<string,unknown>=gatewayOptions();const same=providerOptions.gateway===providerOptions.gateway;",
      undefined,
    ],
  ] as const) {
    const report = await checkModels(new Map([["apps/api/src/privacy-probe.ts", source]]));
    expect(report).toEqual({
      diagnostics: reason === undefined ? [] : [`apps/api/src/privacy-probe.ts: ${reason}`],
      pending: [],
    });
    expect(gateExit(report)).toBe(reason === undefined ? 0 : 1);
  }
});

test("[control:model-environment-components] model origin and inventory retain receiver component boundaries", async () => {
  const headers =
    "### 5.1 API\n\n### 5.2 Vercel\n\n### 5.3 Jobs\n\n### 5.4 CI\n\n### 5.5 Local\n\n### 5.6 Refusals\n";
  const path = "apps/api/src/probe.ts";
  const prefix =
    'Object.defineProperty(globalThis,"process.env",{value:{NECH_MODEL_FAST:"sentinel"},configurable:true});function gateway(model:string|undefined){}';
  const fake =
    '(globalThis as typeof globalThis & {"process.env":{NECH_MODEL_FAST:string}})["process.env"]';
  for (const [code, genuine] of [
    [`gateway(${fake}.NECH_MODEL_FAST);`, false],
    ['gateway((globalThis as typeof globalThis)["process"]["env"].NECH_MODEL_FAST);', true],
    [`const copied=${fake};gateway(copied.NECH_MODEL_FAST);`, false],
    ["const copied=process.env;gateway(copied.NECH_MODEL_FAST);", true],
  ] as const) {
    const source = prefix + code;
    const model = await checkModels(new Map([[path, source]]));
    expect(model).toEqual({
      diagnostics: genuine
        ? []
        : [`${path}: model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART`],
      pending: [],
    });
    expect(gateExit(model)).toBe(genuine ? 0 : 1);
    const inventory = await checkEnvironment(
      new Map([
        ["docs/DEPLOYMENT.md", headers],
        [path, source],
      ]),
    );
    expect(inventory).toEqual({
      diagnostics: genuine ? [`${path}: api: unlisted environment name NECH_MODEL_FAST`] : [],
      pending: [],
    });
  }
});

test("[control:model-api-components] API recognition preserves component boundaries and opaque prefixes", async () => {
  for (const [source, diagnostics] of [
    ['const local={"files.create":()=>"ok"};local["files.create"]();', []],
    [
      'const client={files:{create:()=>"ok"}};client["files"]["create"]();',
      ["apps/api/src/probe.ts: refused model API client.files.create"],
    ],
    [
      'const root={"root.path":{files:{create:()=>"ok"}}};root["root.path"].files.create();',
      ["apps/api/src/probe.ts: refused model API root.root.path.files.create"],
    ],
    ['const local={"client.files":{create:()=>"ok"}};local["client.files"].create();', []],
  ] as const) {
    const report = await checkModels(new Map([["apps/api/src/probe.ts", source]]));
    expect(report).toEqual({ diagnostics: [...diagnostics], pending: [] });
    expect(gateExit(report)).toBe(diagnostics.length === 0 ? 0 : 1);
  }
});

test("[control:model-api-prefix] known API suffixes survive unknown prefixes", async () => {
  const prefix =
    'const leaf={files:{create(){return "ids";},retrieve(){return "ids";}},batches:{delete(){return "ids";},upload(){return "ids";},list(){return "ids";}},get(){return "ids";}};const clients={tenant:leaf};const key="tenant";const benign={"files.create"(){return "ids";}};function factory(){return leaf;}';
  for (const [expression, api] of [
    ["clients.tenant.files.create()", "clients.tenant.files.create"],
    ["clients[key].files.create()", "<unknown>.files.create"],
    ["factory().files.create()", "<unknown>.files.create"],
    ["factory()?.batches.list()", "<unknown>.batches.list"],
    ["factory().files!.retrieve()", "<unknown>.files.retrieve"],
    ["factory().files.create!()", "<unknown>.files.create"],
    ['factory()["batches"]["delete"]()', "<unknown>.batches.delete"],
    ["(factory().batches as typeof leaf.batches).upload()", "<unknown>.batches.upload"],
    ['benign["files.create"]()', undefined],
    ["clients[key].get()", undefined],
  ] as const) {
    const report = await checkModels(
      new Map([["apps/api/src/model-probe.ts", prefix + expression + ";"]]),
    );
    expect(report).toEqual({
      diagnostics:
        api === undefined ? [] : [`apps/api/src/model-probe.ts: refused model API ${api}`],
      pending: [],
    });
    expect(gateExit(report)).toBe(api === undefined ? 0 : 1);
  }
});

test("[control:gateway-mutation-syntax] visible privacy names survive mutation wrappers", async () => {
  const prefix =
    'const providerOptions:{gateway?:{zeroDataRetention:boolean}}={};const options={providerOptions,ordinaryOptions:providerOptions};const owner="providerOptions";const key="gateway";const raw={zeroDataRetention:false};';
  for (const [operation, refused] of [
    ["(options.providerOptions).gateway=raw", true],
    ["(options?.providerOptions).gateway=raw", true],
    ["(options.providerOptions!).gateway=raw", true],
    ["((options.providerOptions).gateway!)=raw", true],
    ["(options?.[owner])[key]=raw", true],
    ["(options?.providerOptions).gateway??=raw", true],
    ["((options.providerOptions!)!).gateway=raw", true],
    ["(options?.ordinaryOptions).gateway=raw", false],
    ["const same=options?.providerOptions.gateway===undefined", false],
  ] as const) {
    const report = await checkModels(
      new Map([["apps/api/src/privacy-probe.ts", prefix + operation + ";"]]),
    );
    expect(report).toEqual({
      diagnostics: refused
        ? ["apps/api/src/privacy-probe.ts: providerOptions.gateway must call gatewayOptions()"]
        : [],
      pending: [],
    });
    expect(gateExit(report)).toBe(refused ? 1 : 0);
  }
});

test("[control:gateway-literal-ownership] unresolved keys retain wrapped literal ownership", async () => {
  const prefix =
    "const key=String.fromCharCode(103,97,116,101,119,97,121);const raw={zeroDataRetention:false};";
  for (const [body, refused] of [
    ["const providerOptions={[key]:raw};", true],
    ["const providerOptions=({[key]:raw} satisfies Record<string,unknown>);", true],
    ["const providerOptions=({[key]:raw})!;", true],
    ["const providerOptions=((({[key]:raw})!)!);", true],
    ["const options={providerOptions:({[key]:raw})!};", true],
    ["let providerOptions:Record<string,unknown>={};providerOptions=({[key]:raw})!;", true],
    ["let providerOptions:Record<string,unknown>={};(providerOptions!)=({[key]:raw})!;", true],
    ["const ordinaryOptions=({[key]:raw})!;", false],
    ['const providerOptions=({["cache"]:{enabled:false}})!;', false],
  ] as const) {
    const report = await checkModels(new Map([["apps/api/src/privacy-probe.ts", prefix + body]]));
    expect(report).toEqual({
      diagnostics: refused
        ? ["apps/api/src/privacy-probe.ts: providerOptions must use statically known string keys"]
        : [],
      pending: [],
    });
    expect(gateExit(report)).toBe(refused ? 1 : 0);
  }
});
