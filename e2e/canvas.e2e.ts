import { expect, Locator, Page, test } from "@playwright/test";

interface Point {
  x: number;
  y: number;
}

// Both points are outside 600x100, the initial size of the canvas before it's measured.
const FROM: Point = { x: 400, y: 300 };
const TO: Point = { x: 700, y: 500 };

let pageErrors: Error[] = [];

test.beforeEach(async ({ page, baseURL }) => {
  pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e));

  // Avoid depending on external services such as Google APIs.
  await page.route(
    (url) => url.origin !== new URL(baseURL!).origin,
    (route) => route.abort(),
  );

  await page.clock.install({ time: "2026-01-01T00:00:00Z" });
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Start with no workspace" }).click();
  // Stop the timers of the app. Saving a sheet thumbnail redraws the canvas a few seconds after each change,
  // so a redraw that is missing right after an operation would be hidden by it.
  await page.clock.pauseAt("2026-01-01T01:00:00Z");
});

test.afterEach(async ({ page }) => {
  // Let the delayed processes run, such as saving a sheet thumbnail.
  await page.clock.runFor(5000);
  expect(pageErrors).toEqual([]);
});

test("should fit the canvas to the window on load and after resizing the window", async ({ page }) => {
  await expectCanvasSize(page, 1200, 800);

  await page.setViewportSize({ width: 900, height: 600 });
  await expectCanvasSize(page, 900, 600);

  await page.setViewportSize({ width: 1300, height: 850 });
  await expectCanvasSize(page, 1300, 850);
});

test("should draw a shape and move it by dragging", async ({ page }) => {
  const canvas = getCanvas(page);
  await expect.poll(() => isPainted(canvas, FROM)).toBe(false);

  await test.step("draw a rectangle by dragging it from the toolbar", async () => {
    await drawRectangle(page, FROM);
    await expect.poll(() => isPainted(canvas, TO)).toBe(false);
  });

  await test.step("drag the rectangle", async () => {
    await page.mouse.move(FROM.x, FROM.y);
    await drag(page, TO, async () => {
      // Check before releasing the button, because the shape has to follow the mouse.
      await expect.poll(() => isPainted(canvas, TO)).toBe(true);
      await expect.poll(() => isPainted(canvas, FROM)).toBe(false);
    });
    await expect.poll(() => isPainted(canvas, TO)).toBe(true);
    await expect.poll(() => isPainted(canvas, FROM)).toBe(false);
  });
});

test("should redraw shapes after resizing the window", async ({ page }) => {
  const canvas = getCanvas(page);
  await drawRectangle(page, TO);

  // Changing the size of a canvas clears it.
  await test.step("shrink the window", async () => {
    await page.setViewportSize({ width: 900, height: 600 });
    await expectCanvasSize(page, 900, 600);
    await expect.poll(() => isPainted(canvas, TO)).toBe(true);
  });

  await test.step("bring the shape back into the window", async () => {
    await page.setViewportSize({ width: 600, height: 400 });
    await expectCanvasSize(page, 600, 400);
    await page.setViewportSize({ width: 1300, height: 850 });
    await expectCanvasSize(page, 1300, 850);
    await expect.poll(() => isPainted(canvas, TO)).toBe(true);
  });
});

test("should redraw shapes while panning the canvas", async ({ page }) => {
  const canvas = getCanvas(page);
  await drawRectangle(page, FROM);

  await test.step("pan by dragging with the middle button", async () => {
    await page.mouse.move(200, 400);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(200 + TO.x - FROM.x, 400 + TO.y - FROM.y, { steps: 10 });
    // Check before releasing the button, because the canvas has to follow the mouse.
    await expect.poll(() => isPainted(canvas, TO)).toBe(true);
    await expect.poll(() => isPainted(canvas, FROM)).toBe(false);
    await page.mouse.up({ button: "middle" });
  });

  await test.step("pan back with the wheel", async () => {
    await page.keyboard.down("Control");
    await page.mouse.wheel(TO.x - FROM.x, TO.y - FROM.y);
    await page.keyboard.up("Control");
    await expect.poll(() => isPainted(canvas, FROM)).toBe(true);
    await expect.poll(() => isPainted(canvas, TO)).toBe(false);
  });
});

test("should drag a shape from where it's drawn after panning the canvas", async ({ page }) => {
  const canvas = getCanvas(page);
  const panned: Point = { x: FROM.x, y: FROM.y + 200 };
  await drawRectangle(page, FROM);

  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -200);
  await page.keyboard.up("Control");
  await expect.poll(() => isPainted(canvas, panned)).toBe(true);

  await page.mouse.move(panned.x, panned.y);
  await drag(page, TO);
  await expect.poll(() => isPainted(canvas, TO)).toBe(true);
  await expect.poll(() => isPainted(canvas, panned)).toBe(false);
});

test("should redraw shapes after zooming the canvas", async ({ page }) => {
  const canvas = getCanvas(page);
  await drawRectangle(page, FROM);
  // The rectangle is 100x100. These points are on both sides of its right edge.
  const inside: Point = { x: FROM.x + 40, y: FROM.y + 10 };
  const outside: Point = { x: FROM.x + 65, y: FROM.y + 10 };
  await expect.poll(() => isPainted(canvas, inside)).toBe(true);
  await expect.poll(() => isPainted(canvas, outside)).toBe(false);

  await test.step("zoom in with the wheel", async () => {
    await page.mouse.move(FROM.x, FROM.y);
    await zoomByWheel(page, -1, ["110%", "121%", "133%", "146%", "161%"]);
    // The point under the mouse stays, and the rectangle grows around it.
    await expect.poll(() => isPainted(canvas, outside)).toBe(true);
    await expect.poll(() => isPainted(canvas, FROM)).toBe(true);
  });

  await test.step("zoom out with the wheel", async () => {
    await zoomByWheel(page, 1, ["146%", "133%", "121%", "110%", "100%", "91%", "83%", "75%", "68%"]);
    await expect.poll(() => isPainted(canvas, inside)).toBe(false);
    await expect.poll(() => isPainted(canvas, FROM)).toBe(true);
  });
});

test("should drag a shape from where it's drawn after zooming the canvas", async ({ page }) => {
  const canvas = getCanvas(page);
  await drawRectangle(page, FROM);
  await page.mouse.move(FROM.x, FROM.y);
  await zoomByWheel(page, -1, ["110%", "121%", "133%", "146%", "161%"]);

  await drag(page, TO);
  await expect.poll(() => isPainted(canvas, TO)).toBe(true);
  await expect.poll(() => isPainted(canvas, FROM)).toBe(false);
});

test("should redraw shapes after undo and redo", async ({ page }) => {
  const canvas = getCanvas(page);
  await drawRectangle(page, FROM);
  await page.mouse.move(FROM.x, FROM.y);
  await drag(page, TO);
  await expect.poll(() => isPainted(canvas, TO)).toBe(true);

  await test.step("undo moving the rectangle", async () => {
    await page.keyboard.press("Control+z");
    await expect.poll(() => isPainted(canvas, FROM)).toBe(true);
    await expect.poll(() => isPainted(canvas, TO)).toBe(false);
  });

  await test.step("undo adding the rectangle", async () => {
    await page.keyboard.press("Control+z");
    await expect.poll(() => isPainted(canvas, FROM)).toBe(false);
  });

  await test.step("redo both", async () => {
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(() => isPainted(canvas, FROM)).toBe(true);
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(() => isPainted(canvas, TO)).toBe(true);
    await expect.poll(() => isPainted(canvas, FROM)).toBe(false);
  });
});

function getCanvas(page: Page): Locator {
  return page.getByTestId("app-canvas");
}

async function expectCanvasSize(page: Page, width: number, height: number) {
  const canvas = getCanvas(page);
  await expect(canvas).toHaveAttribute("width", `${width}`);
  await expect(canvas).toHaveAttribute("height", `${height}`);
}

/** Drags a rectangle from the toolbar. Its center comes to the point. */
async function drawRectangle(page: Page, p: Point) {
  await page.getByRole("button", { name: "shapes" }).click();
  await page.locator('[data-type="rectangle"]').hover();
  await drag(page, p);
  await expect.poll(() => isPainted(getCanvas(page), p)).toBe(true);
}

/** Turns the wheel step by step, waiting for each scale to be displayed. */
async function zoomByWheel(page: Page, deltaY: number, scales: string[]) {
  for (const scale of scales) {
    await page.mouse.wheel(0, deltaY);
    await expect(page.getByText(scale, { exact: true })).toBeVisible();
  }
}

/** Drags from the current position of the mouse. "beforeRelease" is called while the button is still down. */
async function drag(page: Page, to: Point, beforeRelease?: () => Promise<void>) {
  // Time is stopped, so that the app would regard two drags as a double click without this.
  await page.clock.runFor(500);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await beforeRelease?.();
  await page.mouse.up();
}

/**
 * The canvas is transparent where nothing is drawn because its background and grid belong to other elements.
 * Only opaque pixels count because the preview of a shape being dropped is translucent.
 */
function isPainted(canvas: Locator, p: Point): Promise<boolean> {
  return canvas.evaluate((elm, { x, y }) => {
    const ctx = (elm as HTMLCanvasElement).getContext("2d")!;
    return ctx.getImageData(x, y, 1, 1).data[3] === 255;
  }, p);
}
