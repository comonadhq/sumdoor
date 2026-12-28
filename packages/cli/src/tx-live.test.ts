import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "./cli";

const api = process.env.SUMDOOR_API_URL;
const patRead = "sumdoor_pat_seedPatReadLocalStacksOnlySyntheticKey00000";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a record");
  return Object.fromEntries(Object.entries(value));
}

async function dashboard(origin: string, procedure: string, input: Record<string, string>) {
  const url = new URL("/trpc/transactions." + procedure, origin);
  url.searchParams.set("input", JSON.stringify({ json: input }));
  const response = await fetch(url, { headers: { authorization: "Bearer " + patRead } });
  expect(response.status).toBe(200);
  const { result } = record(await response.json());
  return record(record(record(result).data).json);
}

async function mcpDetail(origin: string, id: string) {
  const name = "transactions_get";
  const version = "2026-07-28";
  const method = "tools/call";
  const response = await fetch(new URL("/mcp", origin), {
    method: "POST",
    headers: {
      authorization: "Bearer " + patRead,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": version,
      "mcp-method": method,
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        name,
        arguments: { id },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "tx-live", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  const { content, isError } = record(record(await response.json()).result);
  if (isError || !Array.isArray(content)) throw new Error("Expected a Transaction from MCP");
  const { text } = record(content[0]);
  if (typeof text !== "string") throw new Error("Expected MCP text");
  return record(JSON.parse(text));
}

test.skipIf(!api)(
  "pat-read lists every dashboard page, reads a Transaction and cannot update it",
  async () => {
    if (!api || !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(api))
      throw new Error("Expected a local lane API");
    const dir = mkdtempSync(join(tmpdir(), "sumdoor-tx-"));
    async function cli(...args: string[]) {
      let out = "";
      let err = "";
      let refusal: unknown;
      const code = await runCli(["bun", "sumdoor", ...args], {
        env: { SUMDOOR_CONFIG_PATH: join(dir, "config.json"), SUMDOOR_API_URL: api },
        readStdin: async () => patRead,
        stdout: (text) => {
          out += text;
        },
        stderr: (text) => {
          err += text;
        },
        fetch: async (url, options) => {
          const response = await fetch(url, options);
          if (response.status === 403) refusal = await response.clone().json();
          return response;
        },
      });
      return { code, out, err, refusal };
    }
    try {
      expect((await cli("auth", "token", "--token-stdin")).code).toBe(0);
      const dateFrom = "2026-01-01";
      const ids = new Set<string>();
      let cursor: string | null = null;
      do {
        const page = await dashboard(api, "list", cursor ? { dateFrom, cursor } : { dateFrom });
        const range = ["--from", dateFrom, ...(cursor ? ["--cursor", cursor] : [])];
        const json = await cli("tx", "list", "--json", ...range);
        expect(json.code).toBe(0);
        expect(JSON.parse(json.out)).toEqual(page);
        const table = await cli("tx", "list", "--table", ...range);
        expect(table.code).toBe(0);
        const { items, nextCursor } = record(page.data);
        if (!Array.isArray(items) || !items.length) throw new Error("Expected seeded Transactions");
        const lines = table.out.trimEnd().split("\n").slice(-items.length);
        for (const [index, item] of items.entries()) {
          const { id, amountMinor, originalAmountMinor } = record(item);
          if (typeof id !== "string" || ids.has(id)) throw new Error("Missing or duplicate id");
          ids.add(id);
          const amount = record(record(amountMinor).data);
          expect(Number.isSafeInteger(amount.amountMinor)).toBe(true);
          expect(lines[index]?.startsWith(id)).toBe(true);
          expect(lines[index]).toContain(JSON.stringify(amount));
          expect(record(originalAmountMinor).state).toBe("not_available");
          expect(lines[index]).toContain("not_available");
        }
        if (nextCursor !== null && typeof nextCursor !== "string")
          throw new Error("Invalid cursor");
        cursor = nextCursor;
      } while (cursor);
      const [id] = ids;
      if (!id) throw new Error("Expected a Transaction");
      const detail = await dashboard(api, "get", { id });
      expect(await mcpDetail(api, id)).toEqual(detail);
      for (const mode of ["--json", "--table"]) {
        const read = await cli("tx", "get", "--id", id, mode);
        expect(read.code).toBe(0);
        if (mode === "--json") expect(JSON.parse(read.out)).toEqual(detail);
        else expect(read.out).toContain(id);
        const denied = await cli("tx", "update", "--id", id, "--notes", "Test", mode);
        expect(denied.code).toBe(3);
        expect(denied.refusal).toMatchObject({
          code: "SCOPE_REQUIRED",
          requiredScope: "transactions.write",
        });
        expect(denied.err).toContain("Scope required\nRequired scope: transactions.write");
      }
      expect(await dashboard(api, "get", { id })).toEqual(detail);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
