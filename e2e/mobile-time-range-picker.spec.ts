import { expect, test } from "@playwright/test";

import { expectNoHorizontalOverflow, installMobileApi } from "./mobile-fixtures";

test("mobile picker is an opaque focus-trapped sheet without overflow @mobile-core @responsive", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installMobileApi(page);
  await page.goto("/");
  const trigger = page.locator(".time-range-picker__cluster .time-range-picker__input");
  for (const name of ["Step back", "Pause", "Step forward"]) {
    const box = await page.getByRole("button", { name, exact: true }).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Time range" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveCSS("background-color", "rgb(15, 23, 42)");
  await expect(sheet.getByRole("combobox", { name: "Time range picker" })).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  await expectNoHorizontalOverflow(page);
  await page.keyboard.press("Shift+Tab");
  await expect(sheet.getByRole("option", { name: "More" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("combobox", { name: "Time range picker" })).toBeFocused();
  for (const control of [trigger, ...(await sheet.locator("button, input, select").all())]) {
    const box = await control.boundingBox();
    const identity = await control.evaluate(
      (element) =>
        `${element.tagName}:${element.getAttribute("aria-label") ?? element.textContent}`,
    );
    expect(box?.height ?? 0, identity).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0, identity).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("");
});

test("keyboard resize keeps time entry in place @mobile-core @responsive", async ({ page }) => {
  await installMobileApi(page);
  await page.goto("/");
  const trigger = page.locator(".time-range-picker__cluster .time-range-picker__input");
  await expect(trigger).toHaveJSProperty("readOnly", true);
  await trigger.tap();
  const sheet = page.getByRole("dialog", { name: "Time range" });
  const field = sheet.locator(".time-range-picker__input");
  await expect(field).toHaveCSS("font-size", "16px");
  await expect(field).toHaveAttribute("inputmode", "none");
  await field.tap();
  await expect(field).toHaveAttribute("inputmode", "text");
  const top = (await field.boundingBox())!.y;
  const height = await page.evaluate(() => {
    const vv = window.visualViewport!;
    const height = Math.max(220, vv.height - 300);
    Object.defineProperty(vv, "height", { value: height, configurable: true });
    vv.dispatchEvent(new Event("resize"));
    return height;
  });
  await expect.poll(async () => (await field.boundingBox())!.y).toBeCloseTo(top, 0);
  const rect = (await sheet.boundingBox())!;
  expect(rect.y + rect.height).toBeLessThanOrEqual(height + 1);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
