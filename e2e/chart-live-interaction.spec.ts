import { expect, test } from "@playwright/test";
import { FIXED_NOW, installMobileApi } from "./mobile-fixtures";

test("mouse hover works in a narrow overview without fetching or pinning", async ({ page }) => {
  await page.setViewportSize({ width: 512, height: 844 });
  const requests: string[][] = [];
  await installMobileApi(page, "normal", requests);
  await page.goto("/?view=overview&range=259200&live=1&legend=compact");
  const card = page.locator('[data-chart-id="supply-demand"]');
  const canvas = card.locator("canvas");
  await expect(canvas).toHaveAttribute("data-chart-ready", "true");
  const before = requests.length;
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(card.locator('[data-value-scope="cursor"]').first()).toBeVisible();
  await expect(card.locator(".homepage-shared-cursor")).toBeVisible();
  expect(requests.length).toBe(before);
  await expect(page).toHaveURL(/time_play=running/);
  await page.mouse.move(0, 0);
  await expect(card.locator('[data-value-scope="window-latest"]').first()).toBeVisible();
  await expect(page.locator(".homepage-cursor-strip")).toHaveCount(0);
});

test("live headroom refresh preserves plot position and canvas", async ({ page }) => {
  await page.clock.install({ time: FIXED_NOW });
  await installMobileApi(page);
  await page.goto("/?view=overview&range=259200&live=1&legend=compact");
  const card = page.locator('[data-chart-id="overview-headroom"]');
  await card.scrollIntoViewIfNeeded();
  const canvas = card.locator("canvas");
  await expect(canvas).toHaveAttribute("data-chart-ready", "true");
  const before = await canvas.boundingBox();
  const originalCanvas = await canvas.elementHandle();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/series/batch", async (route) => {
    await blocked;
    await route.fallback();
  });
  try {
    await page.clock.setFixedTime(new Date(FIXED_NOW.getTime() + 300_000));
    await page.clock.fastForward(30_000);
    await expect(card).toHaveAttribute("aria-busy", "true");
    const refreshing = await canvas.boundingBox();
    expect(refreshing!.y).toBeCloseTo(before!.y, 0);
    expect(refreshing!.height).toBe(before!.height);
    expect(await canvas.evaluate((node, original) => node === original, originalCanvas)).toBe(true);
  } finally {
    release();
  }
  await expect(card).toHaveAttribute("aria-busy", "false");
  expect((await canvas.boundingBox())!.y).toBeCloseTo(before!.y, 0);
});

test("keyboard readings follow the shared cursor and compare only visible series", async ({
  page,
}) => {
  await installMobileApi(page);
  await page.goto("/?range=21600&compare=previous_period&legend=compact");
  const card = page.locator('[data-chart-id="supply-demand"]');
  const canvas = card.locator("canvas");
  await expect(canvas).toHaveAttribute("data-chart-ready", "true");
  await card.getByRole("button", { name: "Actual demand", exact: true }).click();
  await canvas.focus();
  await page.keyboard.press("Home");
  const tip = card.locator(".chart-readout");
  await expect(tip.getByText("Previous period")).toBeVisible();
  await expect(tip.getByRole("rowheader")).toHaveCount(1);
  const start = await tip.locator("strong").innerText();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await expect(tip.locator("strong")).not.toHaveText(start);
  await expect(page.getByRole("button", { name: "Clear pin", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/time_play=paused/);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await expect(card.locator(".homepage-shared-cursor")).toBeHidden();
});

test("a canceled drag or second touch never pins the inspect cursor", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMobileApi(page);
  await page.goto("/");
  const card = page.locator('[data-chart-id="supply-demand"]');
  await card.getByRole("button", { name: "Open Supply and demand inspect mode" }).click();
  const canvas = card.locator("canvas");
  await expect(canvas).toHaveAttribute("data-chart-ready", "true");
  await canvas.scrollIntoViewIfNeeded();
  await canvas.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const emit = (type: string, pointerId = 1, dx = 0) => {
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          pointerType: "touch",
          bubbles: true,
          button: 0,
          isPrimary: pointerId === 1,
          clientX: rect.left + rect.width / 2 + dx,
          clientY: rect.top + rect.height / 2,
        }),
      );
    };
    emit("pointerdown");
    emit("pointercancel");
    emit("pointerup");
    emit("pointerdown");
    emit("pointerdown", 2);
    emit("pointerup");
    emit("pointerdown");
    emit("pointermove", 1, 25);
    emit("pointerup");
  });
  await expect(card.locator(".chart-readout")).toHaveCount(0);
  await expect(page).toHaveURL(/time_play=running/);
  await canvas.click();
  await expect(card.locator(".chart-readout")).toBeVisible();
});
