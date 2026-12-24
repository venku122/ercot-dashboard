import { expect, type Page } from "@playwright/test";
import { installMobileApi, expectNoHorizontalOverflow } from "./mobile-fixtures";
export async function verifyLayout(page: Page) {
  await installMobileApi(page, "normal");
  await page.goto("/");
  await page.getByRole("button", { name: "More views" }).click();
  await page.getByRole("button", { name: "Layouts & alerts" }).click();
  const dialog = page.getByRole("dialog", { name: "Layouts & alerts" });
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  for (const box of await dialog.getByRole("checkbox").all()) await expect(box).not.toBeChecked();
  const close = dialog.getByLabel("Close Layouts & alerts");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByText("Apply settings")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await dialog.getByText("Create a layout").click();
  await dialog.getByLabel("Layout name").fill("Grid check");
  const add = dialog.getByLabel("Add a favorite");
  await add.selectOption("supply-demand");
  await add.selectOption("frequency");
  await dialog.getByLabel("Move up Grid frequency").click();
  await expect(dialog.locator("li").first()).toContainText("Grid frequency");
  await dialog.getByLabel("Houston Hub at or above").fill("5");
  for (const control of await dialog
    .locator("select,button,input:not([type=checkbox]),summary")
    .all()) {
    const box = await control.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
  if (process.env.ERCOT_PREVIEW_DIR)
    await page.screenshot({
      path: process.env.ERCOT_PREVIEW_DIR + "/layout-" + page.viewportSize()!.width + ".png",
      scale: "css",
    });
  await expectNoHorizontalOverflow(page);
  await dialog.getByText("Apply settings").click();
  await page.reload();
  const favorites = page.getByRole("region", { name: "Favorite charts" });
  await expect(favorites).toContainText("Grid check");
  await expect(favorites.locator("article").first()).toContainText("Grid frequency");
  await expect(favorites.locator("canvas").first()).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await favorites.getByRole("button", { name: "Layouts & alerts" }).click();
  await expect(dialog.getByLabel("Houston Hub at or above")).toHaveValue("5");
  await dialog.getByLabel("Saved on this device").selectOption("");
  await dialog.getByText("Apply settings").click();
  await expect(favorites).toHaveCount(0);
}
