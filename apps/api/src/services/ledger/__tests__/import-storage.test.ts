import { expect, spyOn, test } from "bun:test";

import { fileHash } from "../import-contract";
import { downloadImport, importPath, removeImports, uploadImport } from "../import-storage";

test("[control:B11-TRANSPORT] Storage calls refuse redirects and range reads request identity encoding", async () => {
  const id = crypto.randomUUID();
  const spaceId = crypto.randomUUID();
  const filePath = importPath(spaceId, id);
  const bytes = Buffer.from("Day,Memo\n2026-01-01,Tea");
  const calls: unknown[] = [];
  const intercept = async (...[, init]: Parameters<typeof fetch>) => {
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method,
      redirect: init?.redirect,
      encoding: headers.get("accept-encoding"),
    });
    return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
  };
  const storage = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(intercept, { preconnect: globalThis.fetch.preconnect }),
  );
  try {
    await uploadImport(filePath, bytes);
    expect(
      await downloadImport({
        id,
        spaceId,
        filePath,
        accountId: crypto.randomUUID(),
        source: "csv",
        fileSha256: fileHash(bytes),
        mapping: {},
        signage: "outflow_negative",
        rowCount: 0,
        invalidRows: [],
        status: "pending",
        undoneAt: null,
        supersededFromDate: null,
        createdAt: new Date().toISOString(),
        startedAt: null,
      }),
    ).toEqual(bytes);
    await removeImports([filePath]);
    expect(calls).toEqual([
      { method: "POST", redirect: "error", encoding: null },
      { method: "GET", redirect: "error", encoding: "identity" },
      { method: "DELETE", redirect: "error", encoding: null },
    ]);
  } finally {
    storage.mockRestore();
  }
});
