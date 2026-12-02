import { expect } from "@playwright/test";

import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

const stack = lane();

test.describe("the home page", { tag: "@lane:spine" }, () => {
  test("renders profile.get on the server, and the browser makes no profile.get request [control:H-hydrate]", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    await page.goto("/");
    await expect(page.getByText(mintedUser.email)).toBeVisible();
    await page.waitForLoadState("networkidle");

    expect(requested).toContain("/");
    expect(requested.filter((path) => path.endsWith("/trpc/profile.get"))).toEqual([]);
    const html = await (await page.request.get("/")).text();
    expect(html).toContain(`<p>${mintedUser.email}</p>`);
  });
});
