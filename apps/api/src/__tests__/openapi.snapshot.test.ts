import { expect, test } from "bun:test";

import { validate } from "@scalar/openapi-parser";

import { CONFIRM_TOKEN_HEADER } from "../api/confirm";
import { OPENAPI_SNAPSHOT, snapshotDocument } from "../rest/openapi-snapshot";

test("the committed OpenAPI snapshot is the app router's document; `bun run openapi:snapshot` in apps/api writes it [control:O-snapshot]", async () => {
  expect(JSON.parse(await Bun.file(OPENAPI_SNAPSHOT).text())).toEqual(snapshotDocument());
});

test("the app router's document validates as OpenAPI 3.1", async () => {
  expect(await validate(snapshotDocument())).toMatchObject({ valid: true, errors: [] });
});

test("Inbox rotation takes confirmation in the REST header with no JSON body", async () => {
  const document = JSON.parse(await Bun.file(OPENAPI_SNAPSHOT).text());
  const path = "paths./v1/inbox/rotate-address.post";
  expect(document).toHaveProperty(path + ".parameters", [
    expect.objectContaining({ in: "header", name: CONFIRM_TOKEN_HEADER }),
  ]);
  expect(document).not.toHaveProperty(path + ".requestBody");
});
