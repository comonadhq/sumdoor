import { afterAll, beforeAll, expect, test } from "bun:test";

import { fixtureRouter } from "../__tests__/fixtures/router";
import { keepPatReadLastUsed, openDatabase, SEED_PAT_READ } from "../__tests__/harness";
import { createApp } from "../app";

const database = openDatabase();
let restorePatRead: () => Promise<unknown>;

beforeAll(async () => {
  restorePatRead = await keepPatReadLastUsed(database);
});
afterAll(async () => {
  await restorePatRead();
  await database.$client.end();
});

test("a static path is never shadowed by a {param} one that its router declares first [control:P-static]", async () => {
  const app = createApp({ database, env: {}, router: fixtureRouter });
  const read = async (path: string) => {
    const res = await app.request(path, { headers: { authorization: `Bearer ${SEED_PAT_READ}` } });
    return res.json();
  };

  expect([await read("/v1/things/export"), await read("/v1/things/one")]).toEqual([
    "export",
    { id: "one" },
  ]);
});
