import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { createAccount } from "@sumdoor/db/queries/accounts";
import * as batchQueries from "@sumdoor/db/queries/import-batches";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  type DoorName,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { asServiceRole, contextFor, openDatabase, withPinnedDay } from "../../../__tests__/harness";
import { createExtractionProvider } from "../../../api/extraction";
import { scrubSentryEvent } from "../../../instrument";
import { createApiLogger } from "../../../logger";
import { MAX_LIST_RESPONSE_CHARS } from "../../../mcp/limits";
import { importsRouter } from "../../../trpc/routers/imports";
import { createJobDispatcher } from "../../jobs/dispatch";
import { callInline, jobDispatcherOf } from "../../jobs/dispatcher-of";
import { proposeMapping } from "../import";
import {
  type BATCH,
  CREATED,
  FILE_BYTES,
  fileHash,
  PREVIEW,
  PROPOSAL,
  RANGE_OUTPUT,
} from "../import-contract";
import { importPath, removeImports } from "../import-storage";
import { run } from "../jobs/import-csv";
import { importJobContext } from "./import-context";
import { openRecomputeStores } from "./recompute-commits";
import { mintAccount } from "./snapshot-fixture";

const database = openDatabase();
const stores = openRecomputeStores(2);
const db = stores.owner.$client;
const stack = z
  .object({
    SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
    SUPABASE_SECRET_KEY: z.string().min(1),
  })
  .parse(process.env);
const home = { homeCountry: "DE", baseCurrency: "EUR" };
const mapping = { date: "Day", description: "Memo", amount: "Amount", currency: "Unit" };
const fileOf = (text: string) => Buffer.from(text).toString("base64");
const csv = (rows: string) => fileOf("Day,Memo,Amount,Unit\n" + rows);
const sign = "outflow_negative";
const telemetry: string[] = [];
const logger = createApiLogger({
  write(line) {
    telemetry.push(line);
  },
});
let doors: FourDoors;
let owner: Person;
let other: Person;
let bearer: string;
let uploadKey: string;
let readOnly: string;
let eur: string;
let usd: string;
let foreign: string;

beforeAll(async () => {
  doors = await openFourDoors(database, undefined, {
    logger,
    onToolCalled: (event) => {
      telemetry.push(JSON.stringify(event));
    },
  });
  owner = await doors.mintPerson("csv-owner", home);
  other = await doors.mintPerson("csv-other", home);
  const writerScopes = ["transactions.read", "transactions.write", "accounts.read"];
  bearer = await doors.mintKey(owner, writerScopes);
  uploadKey = await doors.mintKey(owner, writerScopes);
  readOnly = await doors.mintKey(owner, ["transactions.read"]);
  eur = await mintAccount(stores.owner, owner.spaceId, "EUR");
  usd = await mintAccount(stores.owner, owner.spaceId, "USD");
  foreign = await mintAccount(stores.owner, other.spaceId, "EUR");
});
afterAll(async () => {
  try {
    if (owner) {
      const paths = await db`select id from import_batches where space_id=${owner.spaceId}`;
      await removeImports(paths.map(({ id }) => importPath(owner.spaceId, id)));
      await owner.user.drop();
    }
    await other?.user.drop();
  } finally {
    await doors?.close();
    await stores.close();
    await database.$client.end();
  }
});

function call(door: DoorName, verb: string, input: Record<string, unknown>, token = bearer) {
  return doors.call(door, {
    procedure: "imports." + verb,
    bearer: token,
    input,
    requestId: crypto.randomUUID(),
  });
}
function one(file: string, accountId = eur) {
  return { file, mapping, targets: [{ currency: "EUR", accountId }] };
}
async function create(file: string, account = eur, door: DoorName = "rest") {
  const [batch] = CREATED.parse(
    dataOf(await call(door, "create", one(file, account), uploadKey)),
  ).batches;
  if (!batch) throw new Error("Missing batch");
  return batch;
}
const objects = async () => {
  const res = await fetch(new URL("/storage/v1/object/list/vault", stack.SUPABASE_URL), {
    method: "POST",
    headers: { apikey: stack.SUPABASE_SECRET_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ prefix: owner.spaceId + "/imports/" }),
  });
  return z
    .array(z.object({ name: z.string() }))
    .parse(await res.json())
    .map((row) => row.name)
    .sort();
};

test("[control:B11-PRIVATE] no request carries CSV cells or bytes into logs, tool analytics or Sentry", async () => {
  const marker = "SYNTHETIC-PRIVATE-CELL";
  for (const accepted of [true, false]) {
    const file = fileOf(
      (accepted ? "Day,Memo,Amount,Unit" : "Day,Memo,Amount,Amount") +
        "\n2026-02-02," +
        marker +
        ",1,EUR",
    );
    const start = telemetry.length;
    for (const door of DOORS) {
      const response = await call(door, "proposeMapping", { file, mapping }, readOnly);
      expect(response.ok).toBe(accepted);
    }
    logger.info({ nested: { file } });
    for (const data of [{ json: { file } }, JSON.stringify({ json: { file } })]) {
      telemetry.push(JSON.stringify(scrubSentryEvent({ request: { data } })));
    }
    const events = telemetry.slice(start).join("\n");
    expect(events).toContain("http_request");
    expect(events).toContain("imports_propose_mapping");
    expect(events).not.toContain(marker);
    expect(events).not.toContain(file);
  }
});

test("[control:B11-PROVIDER] empty files and unavailable or invalid extraction produce distinct results", async () => {
  const input = { file: csv("2026-01-01,Tea,3,EUR") };
  const production = createExtractionProvider({ NODE_ENV: "production" });
  expect(dataOf(await call("rest", "proposeMapping", { file: "" }))).toEqual({ state: "empty" });
  await stores.owner.transaction(async (tx) => {
    for (const provider of [
      production,
      { extract: async () => ({ ok: false, refusal: "unavailable" }) as const },
    ]) {
      await expect(proposeMapping(tx, input, provider)).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        cause: { doorError: { reason: "mapping_unavailable" } },
      });
    }
    expect(
      await proposeMapping(tx, input, {
        extract: async () => ({ ok: false, refusal: "invalid_answer" }),
      }),
    ).toMatchObject({
      state: "ready",
      data: { mapping: null, source: null, currencies: null },
    });
    const preset = await Bun.file(
      join(import.meta.dir, "../../../../../../packages/import/goldens/n26.csv"),
    ).bytes();
    expect(
      await proposeMapping(tx, { file: Buffer.from(preset).toString("base64") }, production),
    ).toMatchObject({ state: "ready", data: { source: "n26" } });
  });
});

test("[control:B11-DOORS] all four Doors preserve invalid rows, choices and committed counts", async () => {
  const file = csv("broken,NEVER-STORE-41,3,EUR");
  const { id } = await create(file);
  for (const status of ["pending", "completed"]) {
    for (const door of DOORS) {
      const reply = await call(door, "preview", {
        id,
        mapping: door === "rest" ? JSON.stringify(mapping) : mapping,
      });
      const { data } = PREVIEW.parse(dataOf(reply));
      expect(data).toMatchObject({
        status,
        row_count: 0,
        invalid_row_count: status === "pending" ? 0 : 1,
        rows: [],
        invalid: [{ line: 2, reason: "date_unreadable" }],
        signageNeedsChoice: status === "pending",
      });
      expect(
        refusalOf(
          await call(door, "proposeMapping", {
            file: fileOf("Day,Memo,Amount,Amount,Unit\nbad,X,5,1,EUR"),
          }),
        ),
      ).toEqual({ code: "BAD_REQUEST", reason: "duplicate_headers" });
    }
    if (status === "pending") {
      expect(refusalOf(await call("rest", "confirm", { id }))).toEqual({
        code: "BAD_REQUEST",
        reason: "signage_required",
      });
      expect(dataOf(await call("rest", "confirm", { id, signage: sign }))).toEqual({ id });
    }
  }
  const [row] = await db`select * from import_batches where id=${id}`;
  expect(JSON.stringify(row)).not.toContain("NEVER-STORE-41");
  expect(row?.invalid_rows).toEqual([{ line: 2, reason: "date_unreadable" }]);
  expect(refusalOf(await call("trpc", "confirm", { id, signage: sign }))).toEqual({
    code: "CONFLICT",
    reason: "import_not_pending",
  });
});

test("[control:B11-LOAD] two targets own separate objects, mappings, Activities, FX and live repeats", async () => {
  const file = csv("2026-01-10,Tea,-2.40,EUR\n2026-01-11,Tea,3.05,USD\n2026-01-12,,4.50,EUR");
  const input = {
    file,
    mapping,
    targets: [
      { accountId: eur, currency: "EUR" },
      { accountId: usd, currency: "USD" },
    ],
  };
  for (const door of DOORS) {
    expect(dataOf(await call(door, "proposeMapping", { file, mapping }))).toMatchObject({
      state: "ready",
      data: { currencies: ["EUR", "USD"] },
    });
  }
  const { batches } = CREATED.parse(dataOf(await call("mcp", "create", input)));
  expect(batches.map((b) => b.preview.data.rows.length)).toEqual([2, 1]);
  const files = await objects();
  for (const { id, currency } of batches) {
    expect(files).toContain(id + ".csv");
    const [row] = await db`select * from import_batches where id=${id}`;
    expect(row).toMatchObject({
      file_path: importPath(owner.spaceId, id),
      source: "csv",
      status: "pending",
      file_sha256: fileHash(Buffer.from(file, "base64")),
    });
    let offset: number | null = 0;
    const pieces: Buffer[] = [];
    while (offset !== null) {
      const reply = RANGE_OUTPUT.parse(
        await callInline(database, "imports.readFile", { batchId: id, offset, length: 17 }),
      );
      pieces.push(Buffer.from(reply.file, "base64"));
      offset = reply.nextOffset;
    }
    expect(Buffer.concat(pieces).toString("base64")).toBe(file);
    expect(dataOf(await call("cli", "confirm", { id, signage: sign }))).toEqual({ id });
    const tx =
      await db`select * from transactions where import_batch_id=${id} order by booked_date`;
    expect(tx.map((r) => r.currency)).toEqual(currency === "EUR" ? ["EUR", "EUR"] : ["USD"]);
    if (currency === "EUR") {
      expect(tx[0]).toMatchObject({
        provider_txn_id: null,
        kind: "standard",
        status: "posted",
        method: null,
        counterparty_name: null,
        raw_description: "Tea",
        flow_type: "uncategorised",
        synthetic: false,
        manual: false,
        fingerprint: fingerprint({
          accountId: eur,
          amountMinor: -240,
          currency,
          description: "Tea",
        }),
        base_currency: "EUR",
      });
      expect(Number(tx[0]?.base_amount_minor)).toBe(-240);
      expect(tx[1]).toMatchObject({ fingerprint: null, flow_type: "income" });
    }
    const activities =
      await db`select type,band,actor_kind,actor_id,door,payload from activities where space_id=${owner.spaceId} and payload->>'importBatchId'=${id} order by type`;
    expect(activities.map((r) => r.type)).toEqual([
      "import_completed",
      "import_created",
      "import_requested",
      "transactions_posted",
    ]);
    expect(activities[0]).toMatchObject({
      actor_kind: "system",
      door: "job",
      band: "notify",
      payload: { rowCount: tx.length, overlapMerged: 0, postedIds: tx.map((r) => r.id) },
    });
    const actor = { actor_kind: "agent", actor_id: owner.user.id, band: "audit" };
    expect(activities[1]).toMatchObject({ ...actor, door: "mcp" });
    expect(activities[2]).toMatchObject({ ...actor, door: "cli" });
    expect(activities[3]).toMatchObject({
      actor_kind: "system",
      door: "job",
      band: "audit",
      payload: { postedIds: tx.map((r) => r.id), supersededIds: [], needsReviewIds: [] },
    });
  }
  expect(refusalOf(await call("rest", "create", input))).toEqual({
    code: "CONFLICT",
    reason: "file_already_imported",
  });
  const repeat = await create(csv("2026-01-10,Tea,-2.40,EUR\n2026-01-12,,4.50,EUR"));
  expect(repeat.preview.data.duplicateCount).toBe(1);
  dataOf(await call("trpc", "confirm", { id: repeat.id, signage: sign }));
  expect(await db`select id from transactions where import_batch_id=${repeat.id}`).toHaveLength(2);
});

test("I12_account_identity_and_currency [control:B11-TARGETS] every refusal precedes the first object and batch", async () => {
  const file = csv("2026-01-01,Item,1,EUR");
  const before = await objects();
  const count = () => db`select count(*) from import_batches where space_id=${owner.spaceId}`;
  const prior = await count();
  for (const input of [
    one(file, usd),
    one(csv("2026-01-01,X,1,EUR\n2026-01-01,X,1,USD")),
    { ...one(file), targets: [{ currency: "EUR", accountId: null }] },
  ]) {
    expect(refusalOf(await call("rest", "create", input))).toMatchObject({
      code: "BAD_REQUEST",
      reason: expect.stringContaining("targets"),
    });
  }
  for (const id of [crypto.randomUUID(), foreign])
    expect(refusalOf(await call("rest", "create", one(file, id)))).toEqual({ code: "FORBIDDEN" });
  expect(refusalOf(await call("rest", "create", one(csv("2026-01-01,X,1,ZZZ"))))).toEqual({
    code: "BAD_REQUEST",
    reason: "currency_unknown",
  });
  for (const verb of ["create", "proposeMapping"]) {
    const upload = (file: string) =>
      call("rest", verb, verb === "create" ? one(file) : { file }, uploadKey);
    expect(refusalOf(await upload(Buffer.alloc(FILE_BYTES + 1).toString("base64")))).toMatchObject({
      code: "BAD_REQUEST",
      reason: expect.stringContaining("file"),
    });
    expect(refusalOf(await upload(fileOf('Day,Memo,Amount,Unit\n"broken')))).toEqual({
      code: "BAD_REQUEST",
      reason: "unreadable_file",
    });
    expect(
      refusalOf(await upload(fileOf("Day,Memo,Amount,Amount,Unit\n2000-01-01,X,1,2,EUR"))),
    ).toEqual({ code: "BAD_REQUEST", reason: "duplicate_headers" });
  }
  expect(await objects()).toEqual(before);
  expect(await count()).toEqual(prior);
});

test("[control:B11-ROLLBACK] a rejected second upload removes the first object and rolls back the batches", async () => {
  const before = await objects();
  const file = csv("2026-01-10,Roll,1,EUR\n2026-01-10,Roll,1,USD");
  const original = globalThis.fetch;
  const spy = spyOn(globalThis, "fetch");
  let writes = 0;
  try {
    spy.mockImplementation(
      Object.assign(
        async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          if (init?.method === "POST" && String(url).includes("/object/vault/") && ++writes === 2)
            return new Response(null, { status: 503 });
          return original(url, init);
        },
        { preconnect: original.preconnect },
      ),
    );
    const reply = await call("rest", "create", {
      file,
      mapping,
      targets: [
        { currency: "EUR", accountId: eur },
        { currency: "USD", accountId: usd },
      ],
    });
    expect(reply).toMatchObject({ status: 503 });
  } finally {
    spy.mockRestore();
  }
  expect(writes).toBe(2);
  expect(await objects()).toEqual(before);
  expect(
    await db`select id from import_batches where space_id=${owner.spaceId} and file_sha256=${fileHash(Buffer.from(file, "base64"))}`,
  ).toHaveLength(0);
});

test("[control:B11-PERSONA] scopes, onboarding, hidden batches and private ranges", async () => {
  const file = csv("2026-01-11,Test,1,EUR");
  const { id } = await create(file);
  const fresh = await doors.mintPerson("csv-fresh", null);
  const otherKey = await doors.mintKey(other, ["transactions.read", "transactions.write"]);
  try {
    for (const door of DOORS) {
      for (const [verb, input] of [
        ["create", one(file)],
        ["confirm", { id }],
      ] as const)
        expect(refusalOf(await call(door, verb, input, readOnly))).toEqual({
          code: "SCOPE_REQUIRED",
          requiredScope: "transactions.write",
        });
      for (const verb of ["preview", "confirm"]) {
        for (const batch of [id, crypto.randomUUID()]) {
          expect(refusalOf(await call(door, verb, { id: batch }, otherKey))).toEqual({
            code: "FORBIDDEN",
          });
        }
      }
    }
    expect(refusalOf(await call("rest", "create", one(file), fresh.jwt))).toEqual({
      code: "CONFLICT",
      reason: "onboarding_incomplete",
    });
    const range = { batchId: id, offset: 0, length: 1 };
    const caller = importsRouter.createCaller(contextFor(database, null));
    await expect(caller.readFile(range)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await db`update import_batches set file_path=null where id=${id}`;
    for (const batchId of [id, crypto.randomUUID()])
      await expect(
        callInline(database, "imports.readFile", { ...range, batchId }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
      });
    for (const verb of ["preview", "confirm"])
      expect(refusalOf(await call("rest", verb, { id }))).toEqual({
        code: "CONFLICT",
        reason: "file_removed",
      });
  } finally {
    await fresh.user.drop();
  }
});

test("[control:B11-DISPATCH] a missing route rolls back, a lost dispatch preserves choices and retry loads once", async () => {
  const file = csv("03/04/2026,Test,1,EUR");
  const { id } = await create(file);
  expect(refusalOf(await call("rest", "confirm", { id, signage: sign }))).toEqual({
    code: "BAD_REQUEST",
    reason: "ambiguous_columns",
  });
  const input = { id, mapping: { ...mapping, date_format: "mdy" }, signage: "outflow_positive" };
  const inspect = () => db`select status,signage from import_batches where id=${id}`;
  const hooks = spyOn(jobDispatcherOf(database), "triggerAfterCommit");
  try {
    hooks.mockImplementation(
      createJobDispatcher({ database, env: { NODE_ENV: "production" } }).triggerAfterCommit,
    );
    expect(await call("rest", "confirm", input)).toMatchObject({ status: 503 });
    expect([...(await inspect())]).toEqual([{ status: "pending", signage: sign }]);
    const calls: unknown[] = [];
    hooks.mockImplementation(
      createJobDispatcher({
        database,
        env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "test" },
        triggerSender: async (task, payload, opts) => {
          calls.push({ task, payload, key: opts?.idempotencyKey });
          throw new Error("Dispatch failed");
        },
      }).triggerAfterCommit,
    );
    expect(await call("rest", "confirm", input)).toMatchObject({ status: 503 });
    expect(calls).toEqual([
      {
        task: "ledger.import_csv",
        payload: { importBatchId: id },
        key: `ledger.import_csv:${id}:${fileHash(Buffer.from(file, "base64"))}`,
      },
    ]);
    expect([...(await inspect())]).toEqual([{ status: "pending", signage: input.signage }]);
    expect(
      await db`select id from activities where type='import_requested' and payload->>'importBatchId'=${id}`,
    ).toHaveLength(0);
  } finally {
    hooks.mockRestore();
  }
  dataOf(await call("mcp", "confirm", input));
  expect([
    ...(await db`select amount_minor::int as amount,booked_date::text as day from transactions where import_batch_id=${id}`),
  ]).toEqual([{ amount: -100, day: "2026-03-04" }]);
});

test("[control:B11-COLLISION] two accepted confirms compete for the same file in one Account", async () => {
  const file = csv("2026-02-02,Overlap,1,EUR");
  const batches = [await create(file), await create(file)];
  const accepted: unknown[] = [];
  const routed = createJobDispatcher({
    database,
    env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "test" },
    triggerSender: async (taskId, payload) => {
      accepted.push(payload);
      return { mode: "trigger", taskId, runId: crypto.randomUUID() };
    },
  });
  const hooks = spyOn(jobDispatcherOf(database), "triggerAfterCommit").mockImplementation(
    routed.triggerAfterCommit,
  );
  try {
    for (const { id } of batches)
      expect(dataOf(await call("rest", "confirm", { id, signage: sign }))).toEqual({ id });
  } finally {
    hooks.mockRestore();
  }
  expect(accepted).toEqual(batches.map(({ id }) => ({ importBatchId: id })));
  const outcomes = await Promise.allSettled(
    batches.map(({ id }) =>
      run(
        { importBatchId: id },
        importJobContext(database, stores.jobs, (procedure, input) =>
          callInline(database, procedure, input),
        ),
      ),
    ),
  );
  expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  const sha = fileHash(Buffer.from(file, "base64"));
  const rows =
    await db`select status,row_count from import_batches where space_id=${owner.spaceId} and file_sha256=${sha} order by status`;
  expect([...rows]).toEqual([
    { status: "completed", row_count: 1 },
    { status: "failed", row_count: 0 },
  ]);
  const alternate = await mintAccount(stores.owner, owner.spaceId, "EUR");
  const { id } = await create(file, alternate, "cli");
  dataOf(await call("trpc", "confirm", { id, signage: sign }));
  expect(await db`select id from transactions where import_batch_id=${id}`).toHaveLength(1);
});

test("[control:B11-HISTORY] confirmed batches reject repeats and move history only earlier", async () => {
  const accountId = await mintAccount(stores.owner, owner.spaceId, "EUR");
  const file = csv("2026-04-03,First,3,EUR");
  const first = await create(file, accountId);
  const second = await create(file, accountId);
  dataOf(await call("rest", "confirm", { id: first.id, signage: sign }));
  expect(refusalOf(await call("rest", "confirm", { id: second.id, signage: sign }))).toEqual({
    code: "CONFLICT",
    reason: "file_already_imported",
  });
  expect(PREVIEW.parse(dataOf(await call("rest", "preview", { id: second.id }))).data.status).toBe(
    "pending",
  );
  for (const [day, expected] of [
    ["2026-04-04", "2026-04-03"],
    ["2026-04-01", "2026-04-01"],
  ] as const) {
    const { id } = await create(csv(day + ",More,2,EUR"), accountId);
    dataOf(await call("rest", "confirm", { id, signage: sign }));
    expect([
      ...(await db`select history_complete_from::text as day from accounts where id=${accountId}`),
    ]).toEqual([{ day: expected }]);
  }
  await db`update import_batches set undone_at=now() where id=${first.id}`;
  dataOf(await call("rest", "confirm", { id: second.id, signage: sign }));
  expect(await db`select id from transactions where import_batch_id=${second.id}`).toHaveLength(1);
});

test("[control:B11-BALANCE] import refreshes an earlier Valuation and leaves its history date", async () => {
  const {
    account: { id },
  } = await createAccount(stores.owner, owner.spaceId, {
    name: "Opening balance",
    kind: "checking",
    classification: "asset",
    currency: "EUR",
    manual: true,
  });
  dataOf(
    await doors.call("trpc", {
      procedure: "accounts.setValuation",
      bearer: owner.jwt,
      input: {
        id,
        date: "2026-10-01",
        kind: "opening_anchor",
        value: { amountMinor: 3000, currency: "EUR" },
      },
    }),
  );
  const batch = await create(csv("2026-10-04,Bus,-2.40,EUR"), id);
  dataOf(await call("trpc", "confirm", { id: batch.id, signage: sign }));
  expect(
    dataOf(
      await doors.call("trpc", {
        procedure: "accounts.balances",
        bearer: owner.jwt,
        input: { date: "2026-10-04" },
      }),
    ),
  ).toMatchObject({
    data: {
      accounts: expect.arrayContaining([
        expect.objectContaining({
          accountId: id,
          balance: { state: "ready", data: { amountMinor: 2760, currency: "EUR" } },
        }),
      ]),
    },
  });
  expect([
    ...(await db`select history_complete_from::text as day from accounts where id=${id}`),
  ]).toEqual([{ day: "2026-10-01" }]);
});

test("[control:B11-CLI] a local CSV path submits bytes, and no file is sent in a URL", async () => {
  const result = await doors.cli(bearer, [
    "import",
    "propose-mapping",
    "--file",
    join(import.meta.dir, "../../../../../../packages/import/goldens/n26.csv"),
    "--json",
  ]);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ state: "ready", data: { source: "n26" } });
});

test("[control:B11-PRESET] the largest anonymised copy keeps the derived preset across confirm and one range", async () => {
  await withPinnedDay("2026-12-28", async () => {
    const bytes = await Bun.file(
      join(import.meta.dir, "../../../../../../packages/import/goldens/monzo.csv"),
    ).bytes();
    const file = Buffer.from(bytes).toString("base64");
    const accountId = await mintAccount(stores.owner, owner.spaceId, "GBP");
    const { data } = z
      .object({ data: z.object({ mapping: z.record(z.string(), z.unknown()) }) })
      .parse(dataOf(await call("rest", "proposeMapping", { file }, owner.jwt)));
    const targets = [{ currency: "GBP", accountId }];
    const [batch] = CREATED.parse(
      dataOf(
        await call(
          "rest",
          "create",
          {
            file,
            mapping: { ...data.mapping, preset: "wrong" },
            targets,
          },
          owner.jwt,
        ),
      ),
    ).batches;
    if (!batch) throw Error("Missing preset batch");
    expect(batch.preview.data.mapping.preset).toBe("monzo");
    const begin = performance.now();
    dataOf(await call("rest", "confirm", { id: batch.id }, owner.jwt));
    const elapsed = performance.now() - begin;
    const [row] =
      await db`select row_count,status,mapping->>'preset' as preset from import_batches where id=${batch.id}`;
    expect(row).toMatchObject({ row_count: 1932, status: "completed", preset: "monzo" });
    expect(bytes.length).toBeLessThanOrEqual(FILE_BYTES / 4);
    expect(elapsed).toBeLessThan(300000);
  });
}, 60000);

function sizedCsv(size: number) {
  return fileOf("Day,Memo,Amount,Unit,Extra\n2026-02-02,Test,1,EUR,".padEnd(size, "x"));
}

for (const door of DOORS) {
  test(`[control:B11-SIZE] ${door} proposes a mapping at the file limit and names file one byte over`, async () => {
    const upload = (size: number) =>
      call(door, "proposeMapping", { file: sizedCsv(size), mapping }, readOnly);
    expect(dataOf(await upload(FILE_BYTES))).toMatchObject({
      state: "ready",
      data: { currencies: ["EUR"] },
    });
    const refused = await upload(FILE_BYTES + 1);
    expect(refusalOf(refused)).toEqual({ code: "BAD_REQUEST", reason: "file: too large" });
    if (door === "rest" || door === "trpc") expect(refused).toMatchObject({ status: 400 });
  }, 30000);
}

test("MCP grants the create file budget only to callers who can write", async () => {
  const file = sizedCsv(FILE_BYTES);
  expect(refusalOf(await call("mcp", "create", one(file), readOnly))).toEqual({
    code: "BAD_REQUEST",
  });
  expect(refusalOf(await call("mcp", "create", one(sizedCsv(FILE_BYTES + 1))))).toEqual({
    code: "BAD_REQUEST",
    reason: "file: too large",
  });
  expect((await create(file, eur, "mcp")).accountId).toBe(eur);
  expect(refusalOf(await call("mcp", "create", one("A".repeat(12 * 1024 * 1024))))).toEqual({
    code: "BAD_REQUEST",
  });
}, 30000);

test("[control:B11-PREVIEW] MCP keeps the batch id when the preview exceeds the response limit", async () => {
  const file = csv(
    Array.from({ length: 250 }, (_, i) => `2026-02-02,Purchase ${i},-1,EUR`).join("\n"),
  );
  const result = dataOf(await call("mcp", "create", one(file)));
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
  const [batch] = CREATED.parse(result).batches;
  if (!batch) throw new Error("MCP dropped the created batch");
  expect(result).toMatchObject({ meta: { truncated: true, returnedItems: 1 } });
  expect(batch).toMatchObject({
    currency: "EUR",
    accountId: eur,
    preview: { data: { status: "pending", signageNeedsChoice: true } },
  });
  expect(batch.preview.data.rows.length).toBeGreaterThan(0);
  expect(batch.preview.data.rows.length).toBeLessThan(250);
  const { id } = batch;
  expect(dataOf(await call("mcp", "confirm", { id, signage: sign }))).toEqual({ id });
  expect(await db`select id from transactions where import_batch_id=${id}`).toHaveLength(250);
}, 30000);

test("MCP keeps a standalone import preview with two oversized lists", async () => {
  const valid = Array.from({ length: 250 }, (_, i) => `2026-02-03,Purchase ${i},-1,EUR`);
  const invalid = Array.from({ length: 1000 }, () => "broken,Ticket,-1,EUR");
  const { id, preview } = await create(csv([...valid, ...invalid].join("\n")));
  for (const list of [preview.data.rows, preview.data.invalid]) {
    expect(JSON.stringify(list).length).toBeGreaterThan(MAX_LIST_RESPONSE_CHARS);
  }
  for (const status of ["pending", "completed"]) {
    if (status === "completed") dataOf(await call("mcp", "confirm", { id, signage: sign }));
    const result = dataOf(await call("mcp", "preview", { id }));
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(result).toMatchObject({
      state: "ready",
      meta: { truncated: true },
      data: {
        status,
        row_count: status === "pending" ? 0 : valid.length,
        invalid_row_count: status === "pending" ? 0 : invalid.length,
        mapping: preview.data.mapping,
      },
    });
    const { data } = PREVIEW.parse(result);
    expect(data.rows[0]).toEqual(preview.data.rows[0]);
    expect(data.invalid[0]).toEqual(preview.data.invalid[0]);
    expect(data.rows.length).toBeLessThan(valid.length);
    expect(data.invalid.length).toBeLessThan(invalid.length);
  }
}, 30000);

function ownerRest(verb: string, input: Record<string, unknown>) {
  return call("rest", verb, input, owner.jwt);
}

test("a CSV without a balance keeps the sign chosen at create", async () => {
  const signage = "outflow_positive";
  const input = { ...one(csv("2026-02-06,Ticket,2.50,EUR")), signage };
  const [batch] = CREATED.parse(dataOf(await ownerRest("create", input))).batches;
  if (!batch) throw new Error("Missing batch");
  const { id, preview } = batch;
  const [stored] = await db`select mapping from import_batches where id=${id}`;
  expect(stored?.mapping).not.toHaveProperty("signage_pending");
  const readBack = PREVIEW.parse(dataOf(await ownerRest("preview", { id })));
  expect(dataOf(await ownerRest("confirm", { id }))).toEqual({ id });
  const chosen = { signage, choices: [], signageNeedsChoice: false };
  expect(preview.data).toMatchObject(chosen);
  expect(readBack.data).toMatchObject(chosen);
  const [completed] = await db`select status, signage from import_batches where id=${id}`;
  expect(completed).toMatchObject({ status: "completed", signage });
  const [row] =
    await db`select amount_minor::int as amount from transactions where import_batch_id=${id}`;
  expect(row?.amount).toBe(-250);
});

test("a CSV without a balance needs a sign after a preview override", async () => {
  const { id, preview } = await create(csv("2026-02-07,Ticket,3.50,EUR"));
  const pending = { signage: sign, choices: ["signage"], signageNeedsChoice: true };
  expect(preview.data).toMatchObject(pending);
  const [stored] = await db`select mapping from import_batches where id=${id}`;
  expect(stored?.mapping).toMatchObject({ signage_pending: true });
  const input = { id, signage: "outflow_positive" };
  const override = PREVIEW.parse(dataOf(await ownerRest("preview", input)));
  expect(PREVIEW.parse(dataOf(await ownerRest("preview", { id }))).data).toMatchObject(pending);
  expect(await ownerRest("confirm", { id })).toMatchObject({
    ok: false,
    status: 400,
    refusal: { code: "BAD_REQUEST", reason: "signage_required" },
  });
  expect(override.data).toMatchObject({
    signage: input.signage,
    choices: [],
    signageNeedsChoice: false,
  });
  expect(dataOf(await ownerRest("confirm", input))).toEqual({ id });
});

for (const choice of ["infer", "create", "preview and confirm", "add balance"]) {
  test(`[control:B11-SIGN] a settled balance respects signage from ${choice}`, async () => {
    const file = fileOf(
      'Day,Memo,Amount,Balance,Unit\n2026-01-01,Open,"1,000","10,000",EUR\n2026-01-02,Spend,200,"9,800",EUR',
    );
    const accountId = await mintAccount(stores.owner, owner.spaceId, "EUR");
    const balanced = { ...mapping, balance: "Balance" };
    const [batch] = CREATED.parse(
      dataOf(
        await ownerRest("create", {
          ...one(file, accountId),
          mapping: choice === "add balance" ? { ...mapping, decimal_separator: "point" } : balanced,
          signage: choice === "create" ? sign : undefined,
        }),
      ),
    ).batches;
    if (!batch) throw new Error("Missing balance batch");
    if (choice === "infer")
      expect(batch.preview.data.choices).toEqual(["decimal_separator", "signage"]);
    if (choice === "create") expect(batch.preview.data.choices).toEqual(["decimal_separator"]);
    const changes = {
      id: batch.id,
      mapping: { ...balanced, decimal_separator: "point" },
      signage: choice === "preview and confirm" ? sign : undefined,
    };
    const inferred = choice === "infer" || choice === "add balance";
    const amount = inferred ? -20000 : 20000;
    const { data } = PREVIEW.parse(dataOf(await call("trpc", "preview", changes)));
    expect(data).toMatchObject({
      choices: [],
      signageNeedsChoice: false,
      signage: inferred ? "outflow_positive" : sign,
    });
    expect(data.rows[1]?.amountMinor).toBe(amount);
    dataOf(await ownerRest("confirm", changes));
    const [spend] =
      await db`select amount_minor::int as amount from transactions where import_batch_id=${batch.id} and booked_date='2026-01-02'`;
    expect(spend?.amount).toBe(amount);
  });
}

const unsetColumns = { counterparty: undefined, balance: undefined };
const unsetChoices = {
  date_format: undefined,
  decimal_separator: undefined,
};
const manualMapping = { ...mapping, ...unsetColumns, ...unsetChoices };

test("tRPC creates a batch with explicit undefined mapping fields", async () => {
  const input = { ...one(csv("2026-02-04,Tea,-1.25,EUR")), mapping: manualMapping };
  const [batch] = CREATED.parse(dataOf(await call("trpc", "create", input))).batches;
  expect(batch?.preview.data).toMatchObject({
    status: "pending",
    rows: [{ amountMinor: -125, counterparty: null }],
  });
});

test("tRPC previews and confirms a batch with explicit undefined mapping fields", async () => {
  const { id } = await create(csv("2026-02-05,Bus,-2.50,EUR"));
  const input = { id, mapping: manualMapping, signage: sign };
  expect(dataOf(await call("trpc", "preview", input))).toMatchObject({
    data: { status: "pending", rows: [{ amountMinor: -250, counterparty: null }] },
  });
  expect(dataOf(await call("trpc", "confirm", input))).toEqual({ id });
  const [batch] = await db`select status, mapping from import_batches where id=${id}`;
  expect(batch?.status).toBe("completed");
  expect(batch?.mapping).toMatchObject(mapping);
  expect(batch?.mapping).not.toHaveProperty("counterparty");
  expect(batch?.mapping).not.toHaveProperty("balance");
});

async function presetProposal(preset: string) {
  const text = await Bun.file(
    join(import.meta.dir, `../../../../../../packages/import/goldens/${preset}.csv`),
  ).text();
  const file = fileOf(text.split(/\r?\n/).slice(0, 2).join("\n"));
  const proposed = PROPOSAL.parse(
    dataOf(await call("rest", "proposeMapping", { file }, uploadKey)),
  );
  if (proposed.state !== "ready" || !proposed.data.mapping) throw Error("Missing proposal");
  return { file, proposed, mapping: proposed.data.mapping };
}

describe("imports.preview mapping Scopes", () => {
  const custom = { ...mapping, description: "Balance" };
  const required = { code: "SCOPE_REQUIRED", requiredScope: "accounts.read" };
  const both = ["transactions.read", "accounts.read"];
  let reader: string;
  let foreignReaders: string[];
  let pending: string;
  let completed: string;
  let preset: string;

  beforeAll(async () => {
    reader = await doors.mintKey(owner, both);
    foreignReaders = [
      await doors.mintKey(other, ["transactions.read"]),
      await doors.mintKey(other, both),
    ];
    const file = (day: string) =>
      fileOf(`Day,Memo,Amount,Unit,Balance\n${day},Coffee,-2.50,EUR,87.50`);
    pending = (await create(file("2026-03-01"))).id;
    completed = (await create(file("2026-03-02"))).id;
    dataOf(await call("rest", "confirm", { id: completed, signage: sign }));

    const { file: presetFile, mapping: presetMapping } = await presetProposal("starling");
    const accountId = await mintAccount(stores.owner, owner.spaceId, "GBP");
    const targets = [{ currency: "GBP", accountId }];
    const input = { file: presetFile, mapping: presetMapping, targets };
    const [batch] = CREATED.parse(dataOf(await ownerRest("create", input))).batches;
    if (!batch) throw new Error("Missing preset batch");
    expect(batch.preview.data.source).toBe("starling");
    preset = batch.id;
  });

  for (const door of DOORS) {
    const mapped = (
      id: string,
      token: string,
      columns: z.input<typeof BATCH>["mapping"] = custom,
    ) =>
      call(
        door,
        "preview",
        { id, mapping: door === "rest" ? JSON.stringify(columns) : columns },
        token,
      );

    for (const status of ["pending", "completed"]) {
      test(`${door} requires accounts.read for a custom mapping on a ${status} batch`, async () => {
        const id = status === "pending" ? pending : completed;
        expect(dataOf(await mapped(id, reader))).toMatchObject({
          data: { status, rows: [{ description: "87.50" }] },
        });
        expect(refusalOf(await mapped(id, readOnly))).toEqual(required);
      });
    }

    test(`${door} requires accounts.read for a custom mapping on a preset batch`, async () => {
      const columns = {
        date: "Date",
        date_format: "dmy",
        description: "Balance (GBP)",
        amount: "Amount (GBP)",
        currency_code: "GBP",
      } satisfies z.input<typeof BATCH>["mapping"];
      expect(dataOf(await mapped(preset, reader, columns))).toMatchObject({
        data: { source: "caller", rows: [{ description: "1481.55" }] },
      });
      expect(refusalOf(await mapped(preset, readOnly, columns))).toEqual(required);
    });

    test(`${door} accepts transactions.read for the stored mapping with or without signage`, async () => {
      const id = pending;
      expect(dataOf(await call(door, "preview", { id }, readOnly))).toMatchObject({
        data: { rows: [{ description: "Coffee", amountMinor: -250 }] },
      });
      expect(
        dataOf(await call(door, "preview", { id, signage: "outflow_positive" }, readOnly)),
      ).toMatchObject({
        data: { rows: [{ description: "Coffee", amountMinor: 250 }] },
      });
    });

    test(`${door} accepts a custom mapping from the dashboard User`, async () => {
      expect(dataOf(await mapped(pending, owner.jwt))).toMatchObject({
        data: { rows: [{ description: "87.50" }] },
      });
    });

    test(`${door} gives the same refusal for a foreign or missing batch with either set of Scopes`, async () => {
      for (const token of foreignReaders) {
        for (const id of [pending, crypto.randomUUID()]) {
          const reply = await mapped(id, token);
          expect(refusalOf(reply)).toEqual({ code: "FORBIDDEN" });
          expect(JSON.stringify(reply)).not.toMatch(/87\.50|Coffee|accounts\.read/);
        }
      }
    });
  }

  for (const door of ["trpc", "mcp"] as const) {
    test(`${door} requires accounts.read on an OAuth token only for a custom mapping`, async () => {
      const client = crypto.randomUUID();
      const mint = async (scopes: string[]) => {
        const token = `sumdoor_at_${crypto.randomUUID()}`;
        await asServiceRole(
          database,
          sql`insert into private.oauth_tokens
          (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes, expires_at, refresh_expires_at)
          values (encode(sha256(convert_to(${token}, 'UTF8')), 'hex'), gen_random_uuid()::text,
            ${client}, ${owner.user.id}, ${owner.spaceId}, ${sql.param(scopes)}, now() + interval '1 hour', now() + interval '1 day')`,
        );
        return token;
      };
      await asServiceRole(
        database,
        sql`insert into private.oauth_clients
        (client_id, name, redirect_uris, scopes, registration_kind)
        values (${client}, 'Import preview', array['http://127.0.0.1/callback'], ${sql.param(both)}, 'dcr')`,
      );
      try {
        const token = await mint(["transactions.read"]);
        const input = { id: pending, mapping: custom };
        expect(dataOf(await call(door, "preview", { id: pending }, token))).toMatchObject({
          data: { rows: [{ description: "Coffee" }] },
        });
        expect(dataOf(await call(door, "preview", input, await mint(both)))).toMatchObject({
          data: { rows: [{ description: "87.50" }] },
        });
        expect(refusalOf(await call(door, "preview", input, token))).toEqual(required);
      } finally {
        await asServiceRole(
          database,
          sql`delete from private.oauth_clients where client_id = ${client}`,
        );
      }
    });
  }
});

for (const preset of ["monzo", "starling", "n26"]) {
  for (const mode of ["omitted", "undefined"]) {
    test(`tRPC leaves the ${preset} counterparty unmapped when ${mode}`, async () => {
      const { file, proposed, mapping: original } = await presetProposal(preset);
      const { counterparty, preset: slug, ...columns } = original;
      expect(slug).toBe(preset);
      expect(counterparty).toBeDefined();
      const currency = proposed.data.currencies?.[0];
      if (!currency) throw Error("Missing currency");
      const mapping = mode === "omitted" ? columns : { ...columns, counterparty: undefined };
      const proposal = PROPOSAL.parse(
        dataOf(await call("trpc", "proposeMapping", { file, mapping })),
      );
      if (proposal.state !== "ready") throw Error("Missing caller proposal");
      const accountId = await mintAccount(stores.owner, owner.spaceId, currency);
      const targets = [{ currency, accountId }];
      const [batch] = CREATED.parse(
        dataOf(await call("trpc", "create", { file, mapping, targets })),
      ).batches;
      if (!batch) throw Error("Missing batch");
      const input = { id: batch.id, mapping, signage: sign };
      const preview = PREVIEW.parse(dataOf(await call("trpc", "preview", input)));
      dataOf(await call("trpc", "confirm", input));
      const rows =
        await db`select counterparty_name is null as unmapped from public.transactions where import_batch_id=${batch.id}`;
      expect({
        source: proposal.data.source,
        mapping: proposal.data.mapping,
        rows: [...rows],
      }).toEqual({
        source: "caller",
        mapping: columns,
        rows: [{ unmapped: true }],
      });
      for (const data of [batch.preview.data, preview.data]) {
        expect(data.source).toBe("caller");
        expect(data.mapping).toEqual(columns);
        expect(data.rows[0]?.counterparty).toBeNull();
      }
    });
  }
}

for (const preset of ["revolut", "wise", "monzo"]) {
  test(`[control:B11-ROUNDTRIP] ${preset} accepts its proposal and columns without date and decimal choices`, async () => {
    const { file, proposed, mapping: original } = await presetProposal(preset);
    const { date_format: _date, decimal_separator: _decimal, ...columns } = original;
    const inputWithUnset = { file, mapping: { ...unsetColumns, ...columns, ...unsetChoices } };
    expect(dataOf(await call("trpc", "proposeMapping", inputWithUnset))).toEqual(proposed);
    if (preset === "monzo") {
      const changed = { file, mapping: { ...columns, counterparty: "Notes and #tags" } };
      expect(dataOf(await call("trpc", "proposeMapping", changed))).toMatchObject({
        data: { source: "caller", mapping: { counterparty: "Notes and #tags" } },
      });
    }
    const accountId = await mintAccount(stores.owner, owner.spaceId, "GBP");
    const [batch] = CREATED.parse(
      dataOf(
        await call("trpc", "create", {
          ...inputWithUnset,
          targets: [{ currency: "GBP", accountId }],
        }),
      ),
    ).batches;
    if (!batch) throw Error("Missing batch");
    for (const candidate of [original, columns]) {
      expect(dataOf(await ownerRest("proposeMapping", { file, mapping: candidate }))).toEqual(
        proposed,
      );
    }
    const expected = { mapping: original, source: preset, signageNeedsChoice: false };
    expect(batch.preview.data).toMatchObject(expected);
    const input = { id: batch.id, mapping: inputWithUnset.mapping };
    expect(PREVIEW.parse(dataOf(await call("trpc", "preview", input))).data).toMatchObject(
      expected,
    );
    dataOf(await call("trpc", "confirm", input));
    const [stored] =
      await db`select status, mapping->>'preset' as preset from import_batches where id=${batch.id}`;
    expect(stored).toMatchObject({ status: "completed", preset });
  });
}

test("manual mappings cannot add preset fields or unknown keys", async () => {
  const file = fileOf("Day,Memo,Amount,Unit,Fee,State\n2026-01-02,Tea,-1,EUR,0,Done");
  for (const extra of [
    { fee: "Fee" },
    { state: "State", state_completed: ["Done"] },
    { unexpected: "Fee" },
  ]) {
    for (const verb of ["proposeMapping", "create"]) {
      const input = {
        ...(verb === "create" ? one(file) : { file }),
        mapping: { ...mapping, ...extra },
      };
      expect(refusalOf(await ownerRest(verb, input))).toMatchObject({ code: "BAD_REQUEST" });
    }
  }
});

test("[control:B11-NUL] a NUL in a header or row refuses the import before any write", async () => {
  const before = await objects();
  const count = () => db`select count(*) from import_batches where space_id=${owner.spaceId}`;
  const prior = await count();
  for (const name of ["Me\0mo", "Memo"]) {
    const file = fileOf(
      `Day,${name},Amount,Unit\n2026-01-01,${name === "Memo" ? "Te\0a" : "Tea"},1,EUR`,
    );
    const response = await ownerRest("create", {
      ...one(file),
      mapping: { ...mapping, description: name },
    });
    expect(response).toMatchObject({ status: 400 });
    expect(refusalOf(response)).toEqual({ code: "BAD_REQUEST", reason: "unreadable_file" });
    expect(await objects()).toEqual(before);
    expect(await count()).toEqual(prior);
  }
});

for (const failure of ["first upload", "second batch"]) {
  test(`[control:B11-CLEANUP] preserve the ${failure} failure when Storage refuses deletion`, async () => {
    const file = csv("2026-01-10,Undo,1,EUR\n2026-01-10,Undo,1,USD");
    const original = globalThis.fetch;
    const writes: string[] = [];
    const intercept = async (...[url, init]: Parameters<typeof fetch>) => {
      if (String(url).includes("/object/vault") && init?.method) {
        writes.push(init.method);
        return new Response(null, {
          status: failure === "first upload" || init.method === "DELETE" ? 503 : 200,
        });
      }
      return original(url, init);
    };
    const storage = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(intercept, { preconnect: original.preconnect }),
    );
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const insert = batchQueries.createImportBatch;
    const query = spyOn(batchQueries, "createImportBatch")
      .mockImplementationOnce(insert)
      .mockRejectedValueOnce(new Error("Batch insert failed"));
    try {
      const response = await ownerRest("create", {
        file,
        mapping,
        targets: [
          { currency: "EUR", accountId: eur },
          { currency: "USD", accountId: usd },
        ],
      });
      if (failure === "first upload") {
        expect(writes).toEqual(["POST"]);
        expect(refusalOf(response)).toEqual({
          code: "SERVICE_UNAVAILABLE",
          reason: "storage_unavailable",
        });
      } else {
        expect(writes).toEqual(["POST", "DELETE"]);
        expect(query).toHaveBeenCalledTimes(2);
        expect(response).toMatchObject({ status: 500, refusal: { code: "INTERNAL" } });
        expect(errors.mock.calls).toContainEqual([
          JSON.stringify({ level: "error", event: "import_upload_cleanup_failed", count: 1 }),
        ]);
      }
    } finally {
      query.mockRestore();
      errors.mockRestore();
      storage.mockRestore();
    }
    expect(
      await db`select id from import_batches where space_id=${owner.spaceId} and file_sha256=${fileHash(Buffer.from(file, "base64"))}`,
    ).toHaveLength(0);
  });
}
