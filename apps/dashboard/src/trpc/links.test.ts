import { expect, spyOn, test } from "bun:test";

import { createTRPCUntypedClient } from "@trpc/client";
import superjson from "superjson";

import { apiLinks, postQueryPaths } from "./links";

const DOCUMENT = {
  paths: {
    "/v1/imports/mapping": { post: { operationId: "imports.proposeMapping" } },
    "/v1/profile": {
      get: { operationId: "profile.get" },
      patch: { operationId: "profile.update" },
    },
  },
};

test("a query whose Door the document serves on POST goes by POST, and any other query by GET", async () => {
  const sent: string[] = [];
  const record = async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(`${init?.method} ${new URL(String(input)).pathname}`);
    return Response.json({ result: { data: superjson.serialize(null) } });
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(record, { preconnect: () => {} }),
  );
  const postQueries = new Set(postQueryPaths(DOCUMENT));
  const client = createTRPCUntypedClient({
    links: apiLinks({ headers: () => Promise.resolve({}), postQueries }),
  });

  try {
    await client.query("imports.proposeMapping", { file: "a,b" });
    await client.query("profile.get", undefined);
  } finally {
    fetchSpy.mockRestore();
  }

  expect(sent).toEqual(["POST /trpc/imports.proposeMapping", "GET /trpc/profile.get"]);
});

test("the tRPC transport carries confirmation beside the empty Inbox rotation input", async () => {
  const sent: unknown[] = [];
  const record = async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(superjson.parse(String(init?.body)));
    return Response.json({ result: { data: superjson.serialize(null) } });
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(record, { preconnect: () => {} }),
  );
  const client = createTRPCUntypedClient({
    links: apiLinks({ headers: () => Promise.resolve({}), postQueries: new Set() }),
  });
  try {
    await client.mutation("inbox.rotateAddress", {});
    await client.mutation("inbox.rotateAddress", {}, { context: { confirmToken: "challenge" } });
    expect(sent).toEqual([{}, { confirmToken: "challenge" }]);
  } finally {
    fetchSpy.mockRestore();
  }
});
