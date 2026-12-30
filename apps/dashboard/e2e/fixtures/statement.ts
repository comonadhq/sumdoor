import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { z } from "zod";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const previewTable = (page: Page) => page.locator('[data-table-id="transactions-preview"]');
const fixture = (name: string) => join(import.meta.dirname, "import", name + ".csv");
export const pick = (page: Page, name: string) =>
  page.locator("input[type=file]").setInputFiles(fixture(name));
export async function batchId(page: Page) {
  await expect(page).toHaveURL((url) => url.searchParams.has("batch"));
  return z.uuid().parse(new URL(page.url()).searchParams.get("batch"));
}
export async function confirm(page: Page) {
  await button(page, "Confirm import").click();
  await button(page, "Import now").click();
  await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible({
    timeout: 15000,
  });
}

export async function importStatement(page: Page) {
  await pick(page, "statement");
  await expect(page.getByText("Matched the N26 preset.")).toBeVisible();
  await button(page, "Choose accounts").click();
  await button(page, "Preview transactions").click();
  await expect(previewTable(page)).toContainText("Workshop refund");
  const id = await batchId(page);
  await confirm(page);
  return id;
}
