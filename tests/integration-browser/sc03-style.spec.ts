import { expect, test } from "@playwright/test";

test("a direct mobile kiosk visit keeps the urgent-help button visibly red", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/erp.html#/kiosk");

  await expect(
    page.getByRole("heading", { name: "Choose a language" }),
  ).toBeVisible();
  const urgentHelp = page.getByRole("button", { name: "Get urgent help" });
  await expect(urgentHelp).toBeVisible();
  await expect(urgentHelp).toHaveCSS("background-color", "rgb(238, 61, 61)");
});
