import { expect, test } from "bun:test";

import { validate } from "@scalar/openapi-parser";

import { OPENAPI_SNAPSHOT, snapshotDocument } from "../rest/openapi-snapshot";

test("the committed OpenAPI snapshot is the app router's document; `bun run openapi:snapshot` in apps/api writes it [control:O-snapshot]", async () => {
  expect(JSON.parse(await Bun.file(OPENAPI_SNAPSHOT).text())).toEqual(snapshotDocument());
});

test("the app router's document validates as OpenAPI 3.1", async () => {
  expect(await validate(snapshotDocument())).toMatchObject({ valid: true, errors: [] });
});
