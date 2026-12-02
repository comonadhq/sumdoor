import { expect } from "@playwright/test";

import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

test.describe("theme default and persistence", { tag: "@lane:spine" }, () => {
  test("light system has no .dark class on first paint and toggling switches and persists", async ({
    page,
    mintedUser,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    const stack = lane();
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/design-system");

    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    await page.reload();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    await page.getByRole("button", { name: "Light", exact: true }).click();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

    await page.reload();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  });

  test("dark system receives .dark on first paint", async ({ page, mintedUser }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    const stack = lane();
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/design-system");

    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  });
});
