import { expect, test } from "bun:test";

import { openDatabase, OWNER_ID, spaceIdOf } from "../../__tests__/harness";
import { callInline } from "./dispatcher-of";

test("inline job routes enforce both input contracts and reject unknown procedures", async () => {
  const db = openDatabase();
  try {
    const spaceId = await spaceIdOf(db, OWNER_ID);
    const transactionIds = [crypto.randomUUID()];
    expect(await callInline(db, "merchants.candidates", { spaceId, transactionIds })).toEqual({
      merchants: [],
      aliases: [],
      trigrams: [],
    });
    await expect(
      callInline(db, "merchants.candidates", { spaceId, transactionIds, description: "omit" }),
    ).rejects.toThrow();
    await expect(callInline(db, "export.build", { spaceId })).rejects.toThrow("exportId");
    await expect(callInline(db, "export.other", {})).rejects.toThrow("Unknown job procedure");
  } finally {
    await db.$client.end();
  }
});
