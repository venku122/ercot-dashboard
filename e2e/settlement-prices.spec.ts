import { expect, test } from "@playwright/test";
import { installMobileApi, FIXED_NOW_SECONDS } from "./mobile-fixtures";
for (const width of [320, 1440]) {
  test(`settlement comparison preserves interval and selected reference at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMobileApi(page);
    const end = Math.floor(FIXED_NOW_SECONDS / 900) * 900;
    await page.route("**/api/v1/ranking**", (route) => {
      expect(new URL(route.request().url()).searchParams.get("basis")).toBe("interval_end");
      return route.fulfill({
        json: {
          product: "real_time_spp",
          basis: "interval_end",
          interval_start: end - 900,
          interval_end: end,
          rows: [
            { tag: "ercot_region:HB_NORTH", ts: end, value: -40 },
            { tag: "ercot_region:HB_WEST", ts: end, value: 5000 },
            { tag: "ercot_region:HB_HOUSTON", ts: end, value: 30 },
            { tag: "ercot_region:LZ_WEST", ts: end - 900, value: 9900 },
            { tag: "ercot_region:LZ_NORTH", ts: end, value: 42 },
          ],
        },
      });
    });
    await page.goto("/");
    const panel = page.getByRole("region", { name: "Settlement price ranking" });
    await expect(panel).toContainText("4/15 points");
    await expect(panel).toContainText("1 negative");
    await expect(panel).not.toContainText("9900");
    const north = panel.getByRole("button", { name: "North Hub", exact: true });
    await north.focus();
    await page.keyboard.press("Enter");
    await expect(panel).toContainText("+5040.00");
    await expect(page.getByRole("heading", { name: "North Hub · settlement price" })).toBeVisible();
    await expect(page).toHaveURL(/overviewPoint=HB_NORTH/);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await panel.getByRole("button", { name: "LZ_NORTH", exact: true }).click();
    await expect(page.getByRole("heading", { name: "LZ_NORTH history" })).toBeVisible();
    await expect(page.locator('[data-chart-id="pricing"]')).toHaveCount(0);
    await page.goBack();
    await expect(north).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(north).toHaveAttribute("aria-pressed", "true");
    await page.goForward();
    await expect(panel.getByRole("button", { name: "LZ_NORTH", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.goto("/?view=market&marketPoint=HB_NORTH--HU");
    const reference = panel.getByRole("combobox", { name: "Compare with" });
    await expect(reference).toHaveValue("HB_NORTH");
    await reference.selectOption("LZ_NORTH");
    await expect(panel).toContainText("+4958.00");
    await expect(page).toHaveURL(/marketPoint=HB_NORTH--HU/);
    await expect(page).toHaveURL(/overviewPoint=LZ_NORTH/);
    await reference.selectOption("LZ_WEST");
    await expect(panel).toContainText("Selected point absent");
    await expect(panel).not.toContainText("+4958.00");
  });
}
