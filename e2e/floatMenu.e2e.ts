import { expect, test } from "@playwright/test";

test("should open the popup above the menu whenever the menu shows up", async ({ page, baseURL }) => {
  // Avoid depending on external services such as Google APIs.
  await page.route(
    (url) => url.origin !== new URL(baseURL!).origin,
    (route) => route.abort(),
  );
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Start with no workspace" }).click();

  // Clicking a shape type adds the shape to the center of the canvas and selects it.
  await page.getByRole("button", { name: "shapes" }).click();
  await page.locator('[data-type="rectangle"]').click();
  await page.getByRole("button", { name: "Direction", exact: true }).click();

  const direction = page.getByRole("button", { name: "Direction", exact: true });
  const popupItem = page.getByRole("button", { name: "Direction Bottom" });

  // The menu remembers its opened popup, so that the popup shows up along with the menu.
  // Repeat this because it depends on timing whether the popup is measured after the menu is placed.
  for (let i = 0; i < 8; i++) {
    await page.mouse.click(200, 600);
    await expect(direction).toBeHidden();
    await page.keyboard.press("Control+a");
    await expect(popupItem).toBeVisible();
    // Wait for the popup to settle. Its direction isn't updated after that.
    // This also prevents the next click from being regarded as a double click.
    await page.waitForTimeout(400);

    const menuBounds = (await direction.boundingBox())!;
    const itemBounds = (await popupItem.boundingBox())!;
    expect(itemBounds.y + itemBounds.height).toBeLessThanOrEqual(menuBounds.y);
  }
});
