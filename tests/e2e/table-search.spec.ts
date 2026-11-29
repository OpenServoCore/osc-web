import { expect, test, type Page } from "@playwright/test";
import { openTable, tableRow as row } from "./helpers";

async function search(page: Page, query: string): Promise<void> {
  await page.getByRole("button", { name: "Search the table" }).click();
  await page.getByPlaceholder("Search the table").fill(query);
}

test("a label search lists the hit and Enter lands on its row", async ({ page }) => {
  await openTable(page);
  await search(page, "deadline");
  const hit = page.getByRole("option");
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText("response_deadline_us 0x152");
  await expect(hit).toContainText("How it talks / How it talks");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "How it talks" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const cell = row(page, "response_deadline_us").getByRole("cell");
  await expect(cell).toBeVisible();
  await expect(cell).toHaveText(/^\d+ µs$/);
});

test("a jump into a collapsed group expands it", async ({ page }) => {
  await openTable(page);
  await search(page, "duty max");
  const hit = page.getByRole("option");
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText("Settings / Tuning");
  await page.keyboard.press("Enter");
  // Tuning starts collapsed, so a visible row means the jump expanded it.
  await expect(row(page, "duty_max_q15").getByRole("cell")).toHaveText(/^\d+ Q15$/);
});

test("an address search lists the field at that address", async ({ page }) => {
  await openTable(page);
  await search(page, "0x160");
  const hit = page.getByRole("option");
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText("pos_min_phys_counts 0x160");
  await expect(hit).toContainText("Settings / Travel");
});

test("a query nothing matches says so", async ({ page }) => {
  await openTable(page);
  await search(page, "zzz");
  await expect(page.getByText("Nothing matches.")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);
});
