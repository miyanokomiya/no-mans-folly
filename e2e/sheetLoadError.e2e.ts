import { expect, Page, test } from "@playwright/test";

test("should keep the file of a sheet that can't be loaded, and load it by trying again", async ({ page, baseURL }) => {
  // Avoid depending on external services such as Google APIs.
  await page.route(
    (url) => url.origin !== new URL(baseURL!).origin,
    (route) => route.abort(),
  );
  await mockLocalFolder(page);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Local folder" }).click();
  await expect(page.getByText("Synched")).toBeVisible();

  const shapesButton = page.getByRole("button", { name: "shapes" });
  const addShape = async () => {
    await shapesButton.click();
    await page.locator('[data-type="rectangle"]').click();
  };
  await addShape();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Synched")).toBeVisible();
  const url = page.url();
  const [name] = await page.evaluate(() => (window as any).getSheetFileNames());
  const original = await readFile(page, name);
  expect(original.length).toBeGreaterThan(100);

  await page.getByRole("button", { name: "Add Sheet" }).click();
  await expect(page).not.toHaveURL(url);

  await page.evaluate((name) => ((window as any).unreadableFile = name), name);
  await page.getByRole("link", { name: "1. New Sheet" }).click();
  await expect(page.getByRole("alert")).toContainText("This sheet couldn't be loaded");

  await test.step("the sheet can't be edited", async () => {
    const bounds = (await shapesButton.boundingBox())!;
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(page.locator('[data-type="rectangle"]')).toBeHidden();
    await page.mouse.dblclick(400, 300);
    await page.keyboard.type("text");
    await page.keyboard.press("Control+s");
    // Longer than the interval of saving.
    await page.waitForTimeout(6000);
    expect(await readFile(page, name)).toEqual(original);
  });

  await test.step("other sheets are available", async () => {
    await page.getByRole("link", { name: "2. New Sheet" }).click();
    await expect(page.getByRole("alert")).toBeHidden();
    await addShape();
    await page.getByRole("link", { name: "1. New Sheet" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
  });

  await test.step("the sheet is loaded by trying again", async () => {
    await page.evaluate(() => ((window as any).unreadableFile = undefined));
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("alert")).toBeHidden();
    // The shape is at the center of the canvas.
    const alpha = () =>
      page
        .getByTestId("app-canvas")
        .evaluate((elm) => (elm as HTMLCanvasElement).getContext("2d")!.getImageData(600, 400, 1, 1).data[3]);
    await expect.poll(alpha).toBe(255);
    expect(await readFile(page, name)).toEqual(original);
  });
});

test("should save changes of a sheet later when it couldn't be saved before another sheet opens", async ({
  page,
  baseURL,
}) => {
  // Avoid depending on external services such as Google APIs.
  await page.route(
    (url) => url.origin !== new URL(baseURL!).origin,
    (route) => route.abort(),
  );
  await mockLocalFolder(page);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Local folder" }).click();
  await expect(page.getByText("Synched")).toBeVisible();

  await page.getByRole("button", { name: "shapes" }).click();
  await page.locator('[data-type="rectangle"]').click();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Synched")).toBeVisible();
  const url = page.url();
  const [name] = await page.evaluate(() => (window as any).getSheetFileNames());
  const original = await readFile(page, name);
  await page.evaluate((name) => ((window as any).unwritableFile = name), name);

  await page.locator('[data-type="star"]').click();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Failed to sync")).toBeVisible();

  await page.getByRole("button", { name: "Add Sheet" }).click();
  await expect(page).not.toHaveURL(url);
  await expect(page.getByText("Pending...")).toBeVisible();
  expect(await readFile(page, name)).toEqual(original);

  await page.evaluate(() => ((window as any).unwritableFile = undefined));
  await page.getByText("Pending...").click();
  await expect(page.getByText("Synched")).toBeVisible();
  expect(await readFile(page, name)).not.toEqual(original);
});

/**
 * Uses the private file system of the browser as the local folder.
 * The app can't read the file whose name is set to "unreadableFile", and can't save the one set to "unwritableFile".
 */
async function mockLocalFolder(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.showDirectoryPicker = () => navigator.storage.getDirectory();
    w.getSheetFileNames = async () => {
      const names: string[] = [];
      for await (const name of ((await navigator.storage.getDirectory()) as any).keys()) {
        if (name.endsWith(".folly") && name !== "diagram.folly") names.push(name);
      }
      return names;
    };
    const getFile = FileSystemFileHandle.prototype.getFile;
    w.readFile = async (name: string) => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(name);
      return Array.from(new Uint8Array(await (await getFile.call(handle)).arrayBuffer()));
    };
    FileSystemFileHandle.prototype.getFile = function () {
      if (this.name === w.unreadableFile) return Promise.reject(new DOMException("Unreadable", "NotReadableError"));
      return getFile.call(this);
    };
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (...args) {
      if (w.unwritableFile && this.name.startsWith(w.unwritableFile)) {
        return Promise.reject(new DOMException("Unwritable", "NoModificationAllowedError"));
      }
      return createWritable.apply(this, args);
    };
  });
}

function readFile(page: Page, name: string): Promise<number[]> {
  return page.evaluate((name) => (window as any).readFile(name), name);
}
