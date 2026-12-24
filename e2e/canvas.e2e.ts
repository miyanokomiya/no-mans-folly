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

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Start with no workspace" }).click();
});

test.afterEach(() => {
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
    await page.getByRole("button", { name: "shapes" }).click();
    await page.locator('[data-type="rectangle"]').hover();
    await drag(page, FROM);
    await expect.poll(() => isPainted(canvas, FROM)).toBe(true);
    await expect.poll(() => isPainted(canvas, TO)).toBe(false);
  });

  await test.step("drag the rectangle", async () => {
    await page.mouse.move(FROM.x, FROM.y);
    await drag(page, TO);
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

/** Drags from the current position of the mouse. */
async function drag(page: Page, to: Point) {
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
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
