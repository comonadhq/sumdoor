import { expect, spyOn, test } from "bun:test";

import { removeDocumentFiles } from "../documents";

test("Vault requests refuse redirects and stop at the storage deadline", async () => {
  const deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const storage = spyOn(globalThis, "fetch").mockResolvedValue(Response.json([]));
  try {
    await removeDocumentFiles([crypto.randomUUID() + "/inbox/file.pdf"]);
    const init = storage.mock.calls[0]?.[1];
    expect({
      redirect: init?.redirect,
      timeoutMs: timeout.mock.calls[0]?.[0],
      aborted: init?.signal?.aborted,
    }).toEqual({ redirect: "error", timeoutMs: 60_000, aborted: false });
    deadline.abort();
    expect(init?.signal?.aborted).toBe(true);
  } finally {
    storage.mockRestore();
    timeout.mockRestore();
  }
});
