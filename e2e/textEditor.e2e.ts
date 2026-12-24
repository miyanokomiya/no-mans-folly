import { expect, test } from "@playwright/test";

test.use({ hasTouch: true });

test("should focus the text editor when the finger leaves the text after the editor loses focus", async ({
  page,
  baseURL,
}) => {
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
  const center = { x: 600, y: 400 };
  await page.mouse.dblclick(center.x, center.y);
  const editor = page.locator("textarea");
  await expect(editor).toBeFocused();
  await page.keyboard.type("abc");

  // Dismissing the virtual keyboard makes the editor lose focus.
  await editor.blur();
  await expect(editor).not.toBeFocused();

  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [center] });
  await expect(editor).toBeFocused();
  // Let every update caused by touching the text finish.
  await page.waitForTimeout(300);

  // iOS shows the keyboard only when "focus" is called by a user activation, and "pointerdown" of touch isn't that.
  // The editor already has focus here, so check the call itself.
  const focusCount = await editor.evaluateHandle((elm: HTMLTextAreaElement) => {
    const count = { value: 0 };
    const original = elm.focus;
    elm.focus = (...args) => {
      count.value++;
      original.apply(elm, args);
    };
    return count;
  });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => focusCount.evaluate((count) => count.value)).toBeGreaterThan(0);
});
