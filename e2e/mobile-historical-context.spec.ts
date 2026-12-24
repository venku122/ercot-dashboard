import { expect, test } from "@playwright/test";
import { withCssPixelAlignment } from "./screenshot-alignment";

import { installHistoricalContextApi } from "./historical-context-fixtures";
import {
  clickBelowOverviewCharts,
  expectNoHorizontalOverflow,
  FIXED_NOW_SECONDS,
  installMobileApi,
} from "./mobile-fixtures";

const AS_OF = Math.floor(FIXED_NOW_SECONDS / 3_600) * 3_600;

test("historical context is contained and keyboard reachable on mobile @mobile-core", async ({
  page,
}) => {
  const requests: string[] = [];
  await installMobileApi(page);
  await installHistoricalContextApi(page, requests);
  // The records panel must remain operable when fixed chart history is offline.
  await page.route("**/api/v2/tile-catalog**", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/v1/series/chunk?*", (route) => route.fulfill({ status: 503 }));
  await page.goto(
    `/?view=overview&history=0&live=0&from=${String(AS_OF - 21_600)}&to=${String(AS_OF)}&range=21600`,
  );
  const panel = page.getByRole("region", { name: "Historical context and records" });
  const toggle = panel.getByRole("button", { name: "Historical context and records" });
  const toggleBox = await toggle.boundingBox();
  expect(toggleBox).not.toBeNull();
  expect(toggleBox!.height).toBeGreaterThanOrEqual(44);
  await clickBelowOverviewCharts(page, toggle);
  await expect(panel).toContainText("Completed-day peak rank");
  await expectNoHorizontalOverflow(page);

  const exact = panel.getByRole("region", { name: "Exact historical demand evidence" });
  await expect(exact).toHaveAttribute("tabindex", "0");
  expect(await exact.evaluate((element) => getComputedStyle(element).overflowX)).toMatch(
    /auto|scroll/,
  );
  await expectNoHorizontalOverflow(page);
});

test("historical context has stable mobile evidence @mobile-vri", async ({ page }) => {
  const requests: string[] = [];
  await installMobileApi(page);
  await installHistoricalContextApi(page, requests);
  await page.goto(
    `/?view=overview&history=1&live=0&from=${String(AS_OF - 21_600)}&to=${String(AS_OF)}&range=21600`,
  );
  const panel = page.getByRole("region", { name: "Historical context and records" });
  await expect(panel).toContainText("75.3 GW");
  await page.locator(".mobile-section-nav").evaluate((element) => {
    (element as HTMLElement).style.visibility = "hidden";
  });
  await panel.scrollIntoViewIfNeeded();
  await withCssPixelAlignment(panel, () =>
    expect(panel).toHaveScreenshot("historical-context-mobile.png"),
  );
  await withCssPixelAlignment(
    panel.getByRole("region", { name: "Exact historical demand evidence" }),
    () =>
      expect(
        panel.getByRole("region", { name: "Exact historical demand evidence" }),
      ).toHaveScreenshot("historical-context-exact-mobile.png"),
  );
});

test("recent same-hour demand shows qualified comparisons @responsive @mobile-core", async ({
  page,
}) => {
  const requests: string[] = [];
  await installMobileApi(page);
  await installHistoricalContextApi(page, requests, true);
  await page.route("**/api/v2/tile-catalog**", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/v1/series/chunk?*", (route) => route.fulfill({ status: 503 }));
  await page.goto(
    `/?view=overview&history=1&live=0&from=${String(AS_OF - 21600)}&to=${String(AS_OF)}&range=21600`,
  );
  const region = page.getByRole("region", { name: "Recent same-hour demand" });
  await expect(region).toContainText("New observed high");
  await expect(region).toContainText("30 of 60 prior days qualified");
  await expect(region).toContainText("54.5 GW");
  await region.locator("summary").click();
  await expect(region.getByText(/Percentile rank counts/)).toBeVisible();
  expect(requests).toHaveLength(1);
  await expectNoHorizontalOverflow(page);
});
