import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const EDITOR = "/settings/categories";
const GALLERY = "/design-system";
const PICKER_DEMO = '[data-slot="category-picker-demo"]';

const rows = (page: Page) => page.locator('[data-slot="category-row"]');
const row = (page: Page, name: string) =>
  rows(page).filter({ has: page.getByText(name, { exact: true }) });
const picker = (page: Page) => page.getByRole("dialog", { name: "Category", exact: true });
const option = (scope: Locator, name: string) =>
  scope.getByRole("option").filter({ has: scope.page().getByText(name, { exact: true }) });
const mark = (scope: Locator) => scope.locator("svg.lucide").first();
const cellTrigger = (page: Page, rowId: string) =>
  page.locator(`[data-row-id="${rowId}"] [data-placement="cell"]`);

function recordProcedures(page: Page): string[] {
  const procedures: string[] = [];
  page.on("request", (request) => {
    const called = /\/trpc\/([^/]+)$/.exec(new URL(request.url()).pathname)?.[1];
    if (called !== undefined && request.method() !== "OPTIONS") procedures.push(called);
  });
  return procedures;
}

async function holdCreateAnswer(page: Page) {
  const answered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  await page.route("**/trpc/categories.create*", async (route) => {
    const response = await route.fetch();
    answered.resolve();
    await released.promise;
    await route.fulfill({ response });
  });
  return { answered: answered.promise, release: released.resolve };
}

function storedCategory(userId: string, name: string) {
  const safeName = z
    .string()
    .regex(/^[A-Za-z ]+$/)
    .parse(name);
  const json = runPsql(
    stack.dbUrl,
    `SELECT json_build_object('id', c.id, 'icon', c.icon, 'colour', c.colour, 'flowTypeDefault', c.flow_type_default, 'parent', p.slug)
     FROM public.categories c JOIN public.spaces s ON s.id = c.space_id LEFT JOIN public.categories p ON p.id = c.parent_id
     WHERE s.owner_id = '${z.uuid().parse(userId)}'::uuid AND c.name = '${safeName}'`,
  );
  return z
    .object({
      id: z.guid(),
      icon: z.string().nullable(),
      colour: z.string().nullable(),
      flowTypeDefault: z.string().nullable(),
      parent: z.string().nullable(),
    })
    .parse(JSON.parse(json));
}

async function createInEditor(page: Page, name: string) {
  await page.getByRole("button", { name: "New Category", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Category" });
  await sheet.getByRole("textbox", { name: "Name" }).fill(name);
  await sheet.getByRole("button", { name: "Create Category" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(page, name)).toBeVisible();
}

async function startInlineCreate(page: Page, trigger: Locator, name: string) {
  await trigger.click();
  await picker(page).getByRole("combobox").fill(name);
  await picker(page)
    .getByRole("button", { name: `New Category “${name}”` })
    .click();
  await picker(page).getByRole("button", { name: "Create Category" }).click();
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`No box for ${locator}`);
  return box;
}

async function wheelToAndPress(page: Page, name: string) {
  const button = picker(page).getByRole("button", { name, exact: true });
  const { x, y, width } = await boxOf(picker(page));
  await page.mouse.move(x + width / 2, y + 8);
  await page.mouse.wheel(0, 400);
  const hiddenBelowPopup = async () => {
    const popup = await boxOf(picker(page));
    const box = await boxOf(button);
    return Math.max(0, Math.round(box.y + box.height - popup.y - popup.height));
  };
  await expect.poll(hiddenBelowPopup, `px of ${name} below the popup`).toBe(0);
  const box = await boxOf(button);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function expectNoAxeViolationsInBothThemes(page: Page, within = "html") {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((next) => {
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(next);
      document.documentElement.style.colorScheme = next;
    }, theme);
    const { violations } = await new AxeBuilder({ page }).include(within).analyze();
    expect(violations, theme).toEqual([]);
  }
}

test.describe("/settings/categories", { tag: "@lane:b" }, () => {
  test("renders the tree on the server, and the browser makes no categories.list request [control:B10-S4-HYDRATE]", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
    const procedures = recordProcedures(page);
    await page.goto(EDITOR);
    await expect(row(page, "Groceries")).toBeVisible();
    await page.waitForLoadState("networkidle");

    expect(procedures.filter((name) => name.startsWith("categories."))).toEqual([]);
    expect(problems).toEqual([]);
    const html = await (await page.request.get(EDITOR)).text();
    expect(html).toContain('<span class="min-w-0 wrap-anywhere">Groceries</span>');

    const menu = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(menu.locator('[aria-current="page"]')).toHaveAttribute("href", EDITOR);
  });

  test("a search narrows the tree, lives in the URL and shows no_match", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    const all = await rows(page).count();
    expect(all).toBeGreaterThan(50);

    const search = page.getByRole("searchbox", { name: "Search Categories" });
    await search.fill("groceries");
    await expect(page.getByRole("status").filter({ hasText: "1 Category" })).toBeVisible();
    expect(await rows(page).count()).toBeLessThanOrEqual(2);
    await expect(page).toHaveURL(/\?q=groceries$/);
    await page.reload();
    await expect(search).toHaveValue("groceries");
    await expect(row(page, "Groceries")).toBeVisible();
    expect(await rows(page).count()).toBeLessThanOrEqual(2);

    await search.fill("zebra");
    const empty = page.locator('[data-slot="empty-state"][data-variant="no_match"]');
    await expect(empty).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
    await empty.getByRole("button", { name: "Clear search" }).press("Enter");
    await expect(rows(page)).toHaveCount(all);
    await expect(search).toBeFocused();
  });

  test("a seeded Category shows its Flow type default and offers no control", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    await expect(row(page, "Rent").locator('[data-slot="flow-type-chip"]')).toHaveText(
      "Essential regular",
    );
    const seeded = page.locator('[data-slot="category-row"][data-seeded="true"]');
    expect(await seeded.count()).toBe(await rows(page).count());
    await expect(
      seeded.locator('button, a, input, select, textarea, [role="combobox"], [tabindex]'),
    ).toHaveCount(0);
  });

  test("the editor creates a Category and changes only its Flow type default, and both read back", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    const procedures = recordProcedures(page);

    await page.getByRole("button", { name: "New Category", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "New Category" });
    await sheet.getByRole("textbox", { name: "Name" }).fill("Allotment");
    await sheet.getByRole("button", { name: /^Parent Category/ }).click();
    const parents = page.getByRole("dialog", { name: "Parent Category" });
    await parents.getByRole("combobox").fill("housing");
    await option(parents, "Housing").click();
    await expect(sheet.getByRole("button", { name: "Parent Category Housing" })).toBeFocused();
    await sheet.getByRole("radio", { name: "Umbrella" }).click();
    await sheet.getByRole("radio", { name: "Purple" }).click();
    await sheet.getByRole("button", { name: "Create Category" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New Category", exact: true })).toBeFocused();

    const own = row(page, "Allotment");
    await expect(own).toContainText("in Housing");
    await expect(own.getByRole("combobox")).toHaveCount(1);
    for (const role of ["button", "link", "textbox", "checkbox", "menuitem"] as const) {
      await expect(own.getByRole(role), role).toHaveCount(0);
    }
    const field = own.getByRole("combobox", { name: "Flow type default of Allotment" });
    await expect(field).toHaveText("No default");
    await field.click();
    await page.getByRole("option", { name: "Fees & interest" }).click();
    await expect(own.getByRole("status")).toHaveText(
      "The Flow type default of Allotment is saved.",
    );

    await page.reload();
    await expect(field).toHaveText("Fees & interest");
    await expect(mark(own)).toHaveClass(/lucide-umbrella/);
    await expect(mark(own)).toHaveClass(/text-chart-6/);
    expect(storedCategory(mintedUser.id, "Allotment")).toMatchObject({
      icon: "umbrella",
      colour: "chart-6",
      flowTypeDefault: "fees_interest",
      parent: "housing",
    });

    await field.click();
    await page.getByRole("option", { name: "No default" }).click();
    await expect(field).toHaveText("No default");
    await expect.poll(() => storedCategory(mintedUser.id, "Allotment").flowTypeDefault).toBeNull();

    const written = new Set(
      procedures.filter((name) => name.startsWith("categories.") && name !== "categories.list"),
    );
    expect([...written].sort()).toEqual(["categories.create", "categories.update"]);
  });

  test("the create sheet closes on Escape, Back and Cancel, and gives the focus back", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    const opener = page.getByRole("button", { name: "New Category", exact: true });
    const sheet = page.getByRole("dialog", { name: "New Category" });
    const closings = [
      () => page.keyboard.press("Escape"),
      () => page.goBack(),
      () => sheet.getByRole("button", { name: "Cancel" }).click(),
    ];
    for (const close of closings) {
      await opener.click();
      await expect(sheet).toBeVisible();
      await expect(page).toHaveURL(/\?new=true$/);
      await close();
      await expect(sheet).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
      await expect(opener).toBeFocused();
    }
    await page.goto(`${EDITOR}?new=true`);
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
  });

  test("a new Category that the search hides clears the search, also after Escape", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`${EDITOR}?q=rent`);
    const search = page.getByRole("searchbox", { name: "Search Categories" });
    const opener = page.getByRole("button", { name: "New Category", exact: true });
    await expect(row(page, "Rent")).toBeVisible();
    await createInEditor(page, "Zither");
    await expect(search).toHaveValue("");
    await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
    await expect(opener).toBeFocused();

    await search.fill("rent");
    await expect(row(page, "Zither")).toHaveCount(0);
    const held = await holdCreateAnswer(page);
    await opener.click();
    const sheet = page.getByRole("dialog", { name: "New Category" });
    await sheet.getByRole("textbox", { name: "Name" }).fill("Allotment");
    await sheet.getByRole("button", { name: "Create Category" }).click();
    await held.answered;
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    held.release();
    await expect(row(page, "Allotment")).toBeVisible();
    await expect(search).toHaveValue("");
  });

  test("a create that ends after Escape reads the search that the User typed meanwhile", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    const search = page.getByRole("searchbox", { name: "Search Categories" });
    const sheet = page.getByRole("dialog", { name: "New Category" });
    for (const { name, before, typed, after } of [
      { name: "Allotment", before: "rent", typed: "allot", after: "allot" },
      { name: "Zither", before: "", typed: "rent", after: "" },
    ]) {
      await page.goto(`${EDITOR}?q=${before}`);
      const held = await holdCreateAnswer(page);
      await page.getByRole("button", { name: "New Category", exact: true }).click();
      await sheet.getByRole("textbox", { name: "Name" }).fill(name);
      await sheet.getByRole("button", { name: "Create Category" }).click();
      await held.answered;
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await search.fill(typed);
      await expect(page).toHaveURL(new RegExp(`q=${typed}$`));
      held.release();
      await expect(row(page, name)).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expect(search).toHaveValue(after);
      await page.unroute("**/trpc/categories.create*");
    }
  });

  test("a new Category that the search finds keeps the search", async ({ page, mintedUser }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`${EDITOR}?q=rent`);
    await createInEditor(page, "Parental leave");
    await expect(page).toHaveURL(/\?q=rent$/);
    await expect(row(page, "Groceries")).toHaveCount(0);
  });

  test("a refused create keeps the typed name and shows a catalogue sentence and the request id [control:B10-S4-REFUSAL]", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    await createInEditor(page, "Allotment");

    await page.getByRole("button", { name: "New Category", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "New Category" });
    const name = sheet.getByRole("textbox", { name: "Name" });
    await name.fill("allotment");
    const answer = page.waitForResponse((response) =>
      response.url().endsWith("/trpc/categories.create"),
    );
    await name.press("Enter");
    const body = z
      .object({
        error: z.object({ json: z.object({ data: z.object({ requestId: z.string() }) }) }),
      })
      .parse(await (await answer).json());

    const alert = sheet.getByRole("alert");
    await expect(alert).toContainText(
      "This place already has a Category with this name. Type another name.",
    );
    await expect(alert).not.toContainText("category_exists");
    await expect(name).toHaveValue("allotment");
    await alert.getByRole("button", { name: "Error" }).click();
    await expect(page.getByText(body.error.json.data.requestId)).toBeVisible();
  });

  test("a background read that fails keeps the list, the saved value and the typed name", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    await createInEditor(page, "Allotment");
    let refusedReads = 0;
    await page.route("**/trpc/categories.list*", async (route) => {
      refusedReads += 1;
      await route.fulfill({ status: 503, body: "" });
    });
    const field = row(page, "Allotment").getByRole("combobox");
    await field.click();
    await page.getByRole("option", { name: "Debt principal" }).click();
    await expect(field).toHaveText("Debt principal");
    await page.getByRole("button", { name: "New Category", exact: true }).click();
    const name = page.getByRole("dialog").getByRole("textbox", { name: "Name" });
    await name.fill("Half typed");

    await expect(row(page, "Allotment").getByRole("status")).toHaveText(/is saved/, {
      timeout: 20_000,
    });
    expect(refusedReads).toBeGreaterThan(1);
    await expect(field).toHaveText("Debt principal");
    await expect(name).toHaveValue("Half typed");
    expect(await rows(page).count()).toBeGreaterThan(50);
  });

  test("axe finds no violation on the route, in the create sheet and in the list, in both themes", async ({
    page,
    mintedUser,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(EDITOR);
    await createInEditor(page, "Allotment");
    await expectNoAxeViolationsInBothThemes(page);

    await row(page, "Allotment").getByRole("combobox").click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await expectNoAxeViolationsInBothThemes(page);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "New Category", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New Category" })).toBeVisible();
    await expectNoAxeViolationsInBothThemes(page);
  });
});

test.describe("the Category picker in the gallery", { tag: "@lane:b" }, () => {
  test("each placement emits the Category id and nothing else, over categories.list only [control:B10-S4-EMIT]", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    await page.waitForLoadState("networkidle");
    const procedures = recordProcedures(page);
    const groceries = runPsql(
      stack.dbUrl,
      "SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries'",
    );
    const openings = {
      cell: () => cellTrigger(page, "picker-row-1").click(),
      bulk: async () => {
        await page.getByRole("checkbox", { name: "Select row picker-row-3" }).click();
        await page.locator('[data-slot="table-bulk-bar"] [data-placement="bulk"]').click();
      },
      sheet: async () => {
        await page.getByRole("button", { name: "Clear selection" }).click();
        await page.getByRole("button", { name: "Open the sheet with a picker" }).click();
        await page.locator('[data-placement="sheet"]').click();
      },
    };
    for (const placement of ["cell", "bulk", "sheet"] as const) {
      await openings[placement]();
      await picker(page).getByRole("combobox").fill("groceries");
      await option(picker(page), "Groceries").click();
      await expect(picker(page)).toHaveCount(0);
      await expect(page.getByTestId(`picker-emitted-${placement}`)).toHaveText(
        JSON.stringify([groceries]),
      );
    }
    await expect(cellTrigger(page, "picker-row-1")).toHaveText("Groceries");
    await expect(cellTrigger(page, "picker-row-3")).toHaveText("Groceries");
    await expect(page.locator('[data-placement="sheet"]')).toHaveText("Groceries");
    expect(procedures.filter((name) => name !== "categories.list")).toEqual([]);
  });

  test("a search narrows the tree, Enter takes the match and not its parent, and no match says so", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const trigger = cellTrigger(page, "picker-row-1");
    await trigger.click();
    const search = picker(page).getByRole("combobox");
    await expect(search).toBeFocused();
    const all = await picker(page).getByRole("option").count();
    await search.fill("zebra");
    await expect(
      picker(page).locator('[data-slot="empty-state"][data-variant="no_match"]'),
    ).toBeVisible();
    await expect(picker(page).getByRole("option")).toHaveCount(0);
    await picker(page).getByRole("button", { name: "Clear search" }).press("Enter");
    await expect(picker(page).getByRole("option")).toHaveCount(all);
    await expect(search).toBeFocused();

    await search.fill("rent");
    await expect(option(picker(page), "Housing")).toBeVisible();
    expect(await picker(page).getByRole("option").count()).toBeLessThan(all / 4);
    await search.fill("groceries");
    await search.press("Enter");
    await expect(trigger).toHaveText("Groceries");
    await expect(trigger).toBeFocused();
  });

  test("inline create adds the Category, selects it, and its icon and colour read back after a reload [control:B10-S4-INLINE]", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    await page.waitForLoadState("networkidle");
    const procedures = recordProcedures(page);
    const trigger = cellTrigger(page, "picker-row-1");
    await trigger.click();
    await picker(page).getByRole("combobox").fill("Beekeeping");
    await picker(page).getByRole("button", { name: "New Category “Beekeeping”" }).click();
    const name = picker(page).getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Beekeeping");
    await expect(name).toBeFocused();
    await picker(page).getByRole("radio", { name: "Gift" }).click();
    await picker(page).getByRole("radio", { name: "Teal" }).click();
    await picker(page).getByRole("button", { name: "Create Category" }).click();

    await expect(trigger).toHaveText("Beekeeping");
    await expect(trigger).toBeFocused();
    const stored = storedCategory(mintedUser.id, "Beekeeping");
    expect(stored).toMatchObject({ icon: "gift", colour: "chart-5", parent: null });
    await expect(page.getByTestId("picker-emitted-cell")).toHaveText(JSON.stringify([stored.id]));
    expect([...new Set(procedures)].sort()).toEqual(["categories.create", "categories.list"]);

    await page.reload();
    await trigger.click();
    await picker(page).getByRole("combobox").fill("Beekeeping");
    const created = option(picker(page), "Beekeeping");
    await expect(mark(created)).toHaveClass(/lucide-gift/);
    await expect(mark(created)).toHaveClass(/text-chart-5/);
  });

  test("a current Category that the list does not hold keeps the name that the surface passed", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const trigger = cellTrigger(page, "picker-row-2");
    await expect(trigger).toHaveText("Past holidays");
    await expect(mark(trigger)).toHaveClass(/lucide-umbrella/);
    await trigger.click();
    await expect(option(picker(page), "Groceries")).toBeVisible();
    await expect(option(picker(page), "Past holidays")).toHaveCount(0);
    await expect(trigger).toHaveText("Past holidays");
  });

  test("Escape gives the focus back to the trigger, from the search and from the create form", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const trigger = cellTrigger(page, "picker-row-1");
    await trigger.press("Enter");
    await expect(picker(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.press("Enter");
    await picker(page).getByRole("button", { name: "New Category" }).click();
    await picker(page).getByRole("button", { name: "Cancel" }).click();
    await expect(picker(page).getByRole("combobox")).toBeFocused();
    await picker(page).getByRole("button", { name: "New Category" }).click();
    await expect(picker(page).getByRole("textbox", { name: "Name" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("a click and a Space in the picker of a table cell do not open the row", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const openedRow = page.getByTestId("picker-opened-row");
    const trigger = cellTrigger(page, "picker-row-1");
    await trigger.click();
    const search = picker(page).getByRole("combobox");
    await search.click();
    await search.pressSequentially("eating out");
    await expect(search).toHaveValue("eating out");
    await search.press("Enter");
    await expect(picker(page)).toHaveCount(0);
    await trigger.press("Space");
    await expect(picker(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(openedRow).toHaveText("none");

    await page.locator('[data-row-id="picker-row-1"]').getByTestId("table-row-open").click();
    await expect(openedRow).toHaveText("picker-row-1");
  });

  test("Cancel in the create form keeps the search, and Enter takes its match and not the parent", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const groceries = runPsql(
      stack.dbUrl,
      "SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries'",
    );
    await cellTrigger(page, "picker-row-1").click();
    const search = picker(page).getByRole("combobox");
    await search.fill("groceries");
    await picker(page).getByRole("button", { name: "New Category “groceries”" }).click();
    await picker(page).getByRole("button", { name: "Cancel" }).click();
    await expect(search).toHaveValue("groceries");
    await expect(search).toBeFocused();
    await search.press("Enter");
    await expect(page.getByTestId("picker-emitted-cell")).toHaveText(JSON.stringify([groceries]));
    await expect(cellTrigger(page, "picker-row-1")).toHaveText("Groceries");
  });

  test("a create that ends after Escape still selects its Category", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const held = await holdCreateAnswer(page);
    const trigger = cellTrigger(page, "picker-row-1");
    await startInlineCreate(page, trigger, "Beekeeping");
    await held.answered;
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    held.release();

    await expect(trigger).toHaveText("Beekeeping");
    await expect(trigger).toBeFocused();
    const { id } = storedCategory(mintedUser.id, "Beekeeping");
    await expect(page.getByTestId("picker-emitted-cell")).toHaveText(JSON.stringify([id]));
  });

  test("a create that ends after Cancel shows its Category in the list and does not select it", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const held = await holdCreateAnswer(page);
    const trigger = cellTrigger(page, "picker-row-1");
    await startInlineCreate(page, trigger, "Beekeeping");
    await held.answered;
    await picker(page).getByRole("button", { name: "Cancel" }).click();
    await expect(picker(page).locator('[data-variant="no_match"]')).toBeVisible();
    held.release();

    await expect(option(picker(page), "Beekeeping")).toBeVisible();
    await picker(page).getByRole("combobox").fill("beekeep");
    await expect(picker(page).getByRole("option")).toHaveCount(1);
    await expect(trigger).toHaveText("Choose a Category");
  });

  test("a create that ends after Escape does not replace a later choice or close the open list", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const held = await holdCreateAnswer(page);
    const trigger = cellTrigger(page, "picker-row-1");
    await startInlineCreate(page, trigger, "Beekeeping");
    await held.answered;
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await trigger.click();
    await picker(page).getByRole("combobox").fill("groceries");
    await option(picker(page), "Groceries").click();
    await expect(trigger).toHaveText("Groceries");
    await expect(picker(page)).toHaveCount(0);
    await trigger.click();
    held.release();

    await expect(option(picker(page), "Beekeeping")).toBeVisible();
    await picker(page).getByRole("combobox").fill("beekeeping");
    await expect(picker(page).getByRole("option")).toHaveCount(1);
    await expect(trigger).toHaveText("Groceries");
  });

  test("a refused create in a table cell shows its whole sentence and its buttons inside the popup", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const trigger = cellTrigger(page, "picker-row-1");
    await startInlineCreate(page, trigger, "Beekeeping");
    await expect(trigger).toHaveText("Beekeeping");
    await expect(picker(page)).toHaveCount(0);
    await startInlineCreate(page, trigger, "Beekeeping");

    const refusal = picker(page).getByText(
      "This place already has a Category with this name. Type another name.",
    );
    await expect(refusal).toBeVisible();
    const form = picker(page).getByRole("group", { name: "New Category" });
    expect.soft(await form.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    const popup = await boxOf(picker(page));
    for (const inside of [refusal, picker(page).getByRole("button", { name: "Create Category" })]) {
      const { x, width } = await boxOf(inside);
      expect.soft(x).toBeGreaterThanOrEqual(popup.x);
      expect.soft(x + width).toBeLessThanOrEqual(popup.x + popup.width);
    }
  });

  for (const { place, open } of [
    {
      place: "a table cell",
      open: async (page: Page) => cellTrigger(page, "picker-row-1"),
    },
    {
      place: "a sheet",
      open: async (page: Page) => {
        await page.getByRole("button", { name: "Open the sheet with a picker" }).click();
        return page.locator('[data-placement="sheet"]');
      },
    },
  ]) {
    test(`after a refused create in ${place}, the wheel and the mouse reach Create Category and Cancel`, async ({
      page,
      mintedUser,
    }) => {
      await page.setViewportSize({ width: 1440, height: 1200 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(GALLERY);
      const procedures = recordProcedures(page);
      const creates = () => procedures.filter((name) => name === "categories.create").length;
      const trigger = await open(page);
      await startInlineCreate(page, trigger, "Beekeeping");
      await expect(picker(page)).toHaveCount(0);
      await startInlineCreate(page, trigger, "Beekeeping");
      const refusal = picker(page).getByRole("alert");
      await expect(refusal).toBeVisible();
      expect(creates()).toBe(2);

      await wheelToAndPress(page, "Create Category");
      await expect.poll(creates).toBe(3);
      await expect(refusal).toBeVisible();

      await wheelToAndPress(page, "Cancel");
      await expect(picker(page).getByRole("combobox")).toHaveValue("Beekeeping");
    });
  }

  for (const { way, clearSearch } of [
    {
      way: "Clear search",
      clearSearch: (page: Page) =>
        picker(page).getByRole("button", { name: "Clear search" }).click(),
    },
    { way: "Escape", clearSearch: (page: Page) => page.keyboard.press("Escape") },
  ]) {
    test(`${way} gives the highlight back to the current Category, and Enter keeps it`, async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(GALLERY);
      const trigger = cellTrigger(page, "picker-row-1");
      const search = picker(page).getByRole("combobox");
      await trigger.click();
      await search.fill("groceries");
      await search.press("Enter");
      await expect(trigger).toHaveText("Groceries");
      await expect(picker(page)).toHaveCount(0);

      await trigger.click();
      await search.fill("zebra");
      await expect(picker(page).locator('[data-variant="no_match"]')).toBeVisible();
      await clearSearch(page);
      await expect(search).toHaveValue("");
      await search.press("Enter");
      await expect(picker(page)).toHaveCount(0);
      await expect(trigger).toHaveText("Groceries");
    });
  }

  test("a create in the bulk bar that ends after Clear selection does not replace a later choice", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const held = await holdCreateAnswer(page);
    const selectRow = page.getByRole("checkbox", { name: "Select row picker-row-3" });
    const bulkTrigger = page.locator('[data-slot="table-bulk-bar"] [data-placement="bulk"]');
    const cell = cellTrigger(page, "picker-row-3");
    await selectRow.click();
    await startInlineCreate(page, bulkTrigger, "Beekeeping");
    await held.answered;
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Clear selection" }).click();
    await expect(bulkTrigger).toHaveCount(0);

    await selectRow.click();
    await bulkTrigger.click();
    await picker(page).getByRole("combobox").fill("groceries");
    await option(picker(page), "Groceries").click();
    await expect(cell).toHaveText("Groceries");
    await expect(picker(page)).toHaveCount(0);
    await bulkTrigger.click();
    held.release();

    await expect(option(picker(page), "Beekeeping")).toBeVisible();
    await expect(cell).toHaveText("Groceries");
  });

  test("the gallery shows none_yet, and axe finds no violation on it, in both themes", async ({
    page,
    mintedUser,
  }) => {
    test.slow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    const noneYet = page.getByTestId("categories-none-yet");
    await expect(noneYet.locator('[data-variant="none_yet"]')).toContainText(
      "No Categories yet. Create one to sort your Transactions.",
    );
    await noneYet.getByRole("button", { name: "New Category" }).click();
    await expect(noneYet).toContainText("Create pressed: 1");
    await expectNoAxeViolationsInBothThemes(page);
  });

  test("axe finds no violation in the tree, the no_match state and the create form of the picker, in both themes", async ({
    page,
    mintedUser,
  }) => {
    test.slow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(GALLERY);
    await cellTrigger(page, "picker-row-1").click();
    await expect(option(picker(page), "Groceries")).toBeVisible();
    await expectNoAxeViolationsInBothThemes(page, PICKER_DEMO);
    await picker(page).getByRole("combobox").fill("zebra");
    await expect(picker(page).locator('[data-variant="no_match"]')).toBeVisible();
    await expectNoAxeViolationsInBothThemes(page, PICKER_DEMO);
    await picker(page)
      .getByRole("button", { name: /^New Category/ })
      .click();
    await expect(picker(page).getByRole("textbox", { name: "Name" })).toBeVisible();
    await expectNoAxeViolationsInBothThemes(page, PICKER_DEMO);
  });
});

test.describe("two Users", { tag: "@lane:b" }, () => {
  test("a second User sees none of the first User's Categories, in the editor or the picker [control:B10-S4-PERSONA]", async ({
    browser,
    mintedUser,
    freshUser,
  }) => {
    runPsql(
      stack.dbUrl,
      `UPDATE public.spaces SET home_country = 'GB', base_currency = 'GBP' WHERE owner_id = '${freshUser.id}'::uuid;
       UPDATE public.users SET locale = 'en-GB', timezone = 'Europe/London', onboarded_at = now() WHERE id = '${freshUser.id}'::uuid;`,
    );
    const contexts = [await browser.newContext(), await browser.newContext()] as const;
    try {
      const first = await contexts[0].newPage();
      const second = await contexts[1].newPage();
      await signInWithLink(stack, first, mintedUser.email);
      await signInWithLink(stack, second, freshUser.email);
      await first.goto(EDITOR);
      await createInEditor(first, "Allotment");
      await second.goto(EDITOR);
      await createInEditor(second, "Beekeeping");
      await first.reload();

      for (const [page, own, foreign] of [
        [first, "Allotment", "Beekeeping"],
        [second, "Beekeeping", "Allotment"],
      ] as const) {
        await expect(row(page, own)).toHaveCount(1);
        await expect(page.getByText(foreign)).toHaveCount(0);
        await expect(page.locator('[data-slot="category-row"][data-seeded="false"]')).toHaveCount(
          1,
        );
        await page.goto(GALLERY);
        await cellTrigger(page, "picker-row-1").click();
        await expect(option(picker(page), own)).toHaveCount(1);
        await expect(option(picker(page), foreign)).toHaveCount(0);
      }
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});
