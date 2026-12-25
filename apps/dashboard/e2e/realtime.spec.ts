import { expect } from "@playwright/test";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

test.describe("realtime broadcast (B06/S5)", { tag: "@lane:spine" }, () => {
  test("a psql update on a Space reaches the owner within 2 s on a private Broadcast channel and another User receives nothing", async ({
    browser,
    mintedUser,
    freshUser: otherUser,
  }) => {
    const stack = lane();
    runPsql(
      stack.dbUrl,
      `UPDATE public.spaces SET home_country = 'IE', base_currency = 'EUR' WHERE owner_id = '${otherUser.id}'::uuid; ` +
        `UPDATE public.users SET onboarded_at = now() WHERE id = '${otherUser.id}'::uuid;`,
    );
    const ctxOwner = await browser.newContext();
    const ctxOther = await browser.newContext();
    try {
      const ownerPage = await ctxOwner.newPage();
      const otherPage = await ctxOther.newPage();

      await signInWithLink(stack, ownerPage, mintedUser.email);
      await signInWithLink(stack, otherPage, otherUser.email);

      const ownerBridge = ownerPage.locator('[data-slot="realtime-bridge"]');
      const otherBridge = otherPage.locator('[data-slot="realtime-bridge"]');

      await expect(ownerBridge).toHaveAttribute("data-realtime-status", "subscribed", {
        timeout: 10_000,
      });
      await expect(otherBridge).toHaveAttribute("data-realtime-status", "subscribed", {
        timeout: 10_000,
      });

      const ownerSpaceId = await ownerBridge.getAttribute("data-realtime-space");
      expect(ownerSpaceId).not.toBeNull();

      runPsql(
        stack.dbUrl,
        `UPDATE public.spaces SET updated_at = now() WHERE id = '${ownerSpaceId}'::uuid;`,
      );

      await expect(ownerBridge).toHaveAttribute(
        "data-last-realtime-event",
        `spaces:UPDATE:${ownerSpaceId}`,
        { timeout: 2_000 },
      );

      await otherPage.waitForTimeout(400);
      await expect(otherBridge).toHaveAttribute("data-last-realtime-event", "");
    } finally {
      await ctxOwner.close();
      await ctxOther.close();
    }
  });
});
