import { expect, spyOn, test } from "bun:test";

import { lifecycleHooks, resourceCatalog } from "@trigger.dev/core/v3";
import { StandardLifecycleHooksManager } from "@trigger.dev/core/v3/workers";

test("[control:B11-TRIGGER] the CSV task registers one attempt, a timeout and both end hooks", async () => {
  const register = spyOn(resourceCatalog, "registerTaskMetadata");
  const hooks = new StandardLifecycleHooksManager();
  lifecycleHooks.disable();
  lifecycleHooks.setGlobalLifecycleHooksManager(hooks);
  try {
    const freshModule = "./import-csv.ts?registration";
    await import(freshModule);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ledger.import_csv",
        concurrency: expect.objectContaining({ limits: ["db"] }),
        maxDuration: 300,
        retry: expect.objectContaining({ maxAttempts: 1 }),
      }),
    );
    expect(hooks.getTaskFailureHook("ledger.import_csv")).toBeFunction();
    expect(hooks.getTaskCancelHook("ledger.import_csv")).toBeFunction();
  } finally {
    register.mockRestore();
    lifecycleHooks.disable();
  }
});
