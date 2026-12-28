import { readFileSync } from "node:fs";
import { expect, JSHandle, Locator, Page, test } from "@playwright/test";
import { FakeServices, newFakeServices } from "../fakes/services.ts";
import {
  addRectangle,
  addSheet,
  deleteSheet,
  dropImage,
  expectPainted,
  expectRed,
  expectWorkspaceOpen,
  getColor,
  joinRoom,
  leaveRoom,
  openSaveDialog,
  Point,
  save,
  selectSheet,
  startWithoutWorkspace,
} from "./support/app.ts";
import { connectFakeServices } from "./support/fakeServices.ts";

const A = { x: 400, y: 250 };
const B = { x: 800, y: 250 };
const C = { x: 400, y: 550 };
const D = { x: 800, y: 550 };

let services: FakeServices;

// Some of them wait for the interval of saving.
test.describe.configure({ timeout: 60000 });
test.use({ viewport: { width: 1200, height: 800 } });

test.beforeEach(async ({ page }) => {
  services = newFakeServices();
  await connectFakeServices(page, services, "user");
  await mockLocalFolders(page);
});

test("should save sheets and assets to the local folder", async ({ page }) => {
  await openLocalWorkspace(page, "folder");
  await addRectangle(page, A);
  await addSheet(page);
  await addRectangle(page, B);
  await dropImage(page, C);
  // Wait for the interval of saving rather than saving by hand.
  await expect(page.getByText("Pending...")).toBeVisible();
  await expect(page.getByText("Synched")).toBeVisible({ timeout: 20000 });

  await openLocalWorkspace(page, "folder");
  await expectPainted(page, A);
  await expectPainted(page, B, false);
  await selectSheet(page, 2);
  await expectPainted(page, B);
  await expectRed(page, C);
  await expectPainted(page, A, false);
});

test("should merge the diagram into the folder that has another version of it", async ({ page, context }) => {
  await openLocalWorkspace(page, "folder");
  await addRectangle(page, A);
  await dropImage(page, C);
  await save(page);
  await page.evaluate(() => (window as any).copyFolder("folder", "copy"));

  // The diagram is received via the room, because it has to be the same one as the folder has.
  await joinRoom(page, "room");
  // Local folders are shared only within the same browser.
  const guest = await context.newPage();
  await connectFakeServices(guest, services, "user");
  await mockLocalFolders(guest);
  await startWithoutWorkspace(guest);
  await joinRoom(guest, "room");
  await expectPainted(guest, A);
  await expectRed(guest, C);
  await leaveRoom(guest);
  await addRectangle(guest, B);

  await openLocalWorkspace(page, "copy");
  await addRectangle(page, D);
  await save(page);

  await openSaveDialog(guest);
  await setPickedFolder(guest, "copy");
  await guest.getByRole("button", { name: "Local folder" }).click();
  await expect(guest.getByText("Synched")).toBeVisible({ timeout: 20000 });

  for (const reload of [false, true]) {
    if (reload) await openLocalWorkspace(guest, "copy");
    for (const p of [A, B, D]) await expectPainted(guest, p);
    await expectRed(guest, C);
  }
});

for (const action of ["click", "drag"]) {
  test(`should save images of the template inserted by ${action}`, async ({ page }) => {
    await openLocalWorkspace(page, "source");
    await dropImage(page, A);
    const template = await exportAsTemplate(page, A);

    // This folder doesn't have the image yet.
    await openLocalWorkspace(page, "folder");
    const warnings = await watchText(page, "Failed to");
    const item = await openTemplate(page, template);
    // Clicking the template inserts it at the center of the canvas.
    const p = action === "click" ? await getCanvasCenter(page) : C;
    if (action === "click") {
      await item.click();
    } else {
      await item.hover();
      await page.mouse.down();
      await page.mouse.move(p.x, p.y, { steps: 10 });
      // The template follows the pointer only after it's fetched. Snapping lines can be on its center.
      await expect
        .poll(async () => {
          await page.mouse.move(p.x + 1, p.y);
          await page.mouse.move(p.x, p.y);
          return (await getColor(page, { x: p.x + 20, y: p.y + 20 }))[0];
        })
        .toBe(255);
      await page.mouse.up();
    }
    await expectRed(page, p);
    await save(page);
    expect(await warnings.evaluate((w) => w.count)).toBe(0);

    await openLocalWorkspace(page, "folder");
    await expectRed(page, p);
  });
}

for (const missing of [false, true]) {
  test(`should ${missing ? "warn" : "not warn"} when a dropped template ${missing ? "lacks" : "has"} its image`, async ({
    page,
  }) => {
    await openLocalWorkspace(page, "source");
    await dropImage(page, A);
    let template = await exportAsTemplate(page, A);
    if (missing) {
      const embedded = /<image [^>]*href="data:[^>]*>/;
      expect(template).toMatch(embedded);
      template = template.replace(embedded, "");
    }

    await openLocalWorkspace(page, "folder");
    const warnings = await watchText(page, "Failed to");
    const dataTransfer = await page.evaluateHandle((svg) => {
      const ret = new DataTransfer();
      ret.items.add(new File([svg], "image.folly.svg", { type: "image/svg+xml" }));
      return ret;
    }, template);
    // The top left of the image comes to where it's dropped.
    const position = { clientX: C.x - 50, clientY: C.y - 50 };
    await page.getByTestId("app-canvas").dispatchEvent("drop", { dataTransfer, ...position });

    if (missing) {
      await expect(page.getByText("Failed to load 1 asset file(s).")).toBeVisible();
      return;
    }
    await expectRed(page, C);
    await save(page);
    expect(await warnings.evaluate((w) => w.count)).toBe(0);

    await openLocalWorkspace(page, "folder");
    await expectRed(page, C);
  });
}

test("should wait for the icon being saved when its sheet is opened again", async ({ page }) => {
  const name = "icon.svg";
  const assetId = "s123456789012.svg";
  await page.addInitScript((assetId) => {
    const w = window as any;
    const released = new Promise<void>((resolve) => (w.releaseIcon = resolve));
    const { createWritable } = FileSystemFileHandle.prototype;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      if (this.name === assetId) {
        w.savingIcon = true;
        await released;
      }
      return createWritable.apply(this, args);
    };
  }, assetId);
  await openLocalWorkspace(page, "folder");
  await addSheet(page);

  await page.route("https://assets.no-mans-folly.com/shapes/aws/*", (route) => {
    const headers = { "access-control-allow-origin": "*" };
    const body = `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50" fill="#ff0000" /></svg>`;
    return route.request().url().endsWith("/index.json")
      ? route.fulfill({ headers, json: { [name]: assetId } })
      : route.fulfill({ headers, contentType: "image/svg+xml", body });
  });
  await page.getByText("Icons", { exact: true }).click();
  await page.getByRole("button", { name: "AWS" }).click();
  const item = page.getByTitle(name);
  await expect(item.locator("img")).toBeVisible();
  const warnings = await watchText(page, "Failed to");
  await item.click();
  await page.waitForFunction(() => (window as any).savingIcon);

  // Snapping lines and handles can be on its center.
  const center = await getCanvasCenter(page);
  const p = { x: center.x + 10, y: center.y + 10 };
  await expectPainted(page, p);
  await selectSheet(page, 1);
  await expectPainted(page, p, false);
  await selectSheet(page, 2);
  await expectPainted(page, p);
  await page.evaluate(() => (window as any).releaseIcon());
  await expectRed(page, p);
  expect(await warnings.evaluate((w) => w.count)).toBe(0);
});

async function openLocalWorkspace(page: Page, folderName: string) {
  await page.goto("/");
  await setPickedFolder(page, folderName);
  await page.getByRole("button", { name: "Local folder" }).click();
  await expectWorkspaceOpen(page);
}

function setPickedFolder(page: Page, name: string) {
  return page.evaluate((name) => ((window as any).pickedFolder = name), name);
}

/** Uses folders in the private file system of the browser as local ones. */
async function mockLocalFolders(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    const getFolder = async (name: string): Promise<any> =>
      (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
    w.showDirectoryPicker = () => getFolder(w.pickedFolder);

    const copy = async (src: any, dst: any) => {
      for await (const [name, handle] of src.entries()) {
        if (handle.kind === "directory") {
          await copy(handle, await dst.getDirectoryHandle(name, { create: true }));
        } else {
          const writable = await (await dst.getFileHandle(name, { create: true })).createWritable();
          await writable.write(await handle.getFile());
          await writable.close();
        }
      }
    };
    w.copyFolder = async (from: string, to: string) => copy(await getFolder(from), await getFolder(to));
  });
}

/** The shape at the point should be selected. */
async function exportAsTemplate(page: Page, p: Point): Promise<string> {
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.getByText("Export selected shapes as").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByText("Folly SVG", { exact: true }).click(),
  ]);
  return readFileSync(await download.path(), "utf8");
}

/** Lets the template be the only one in the panel. */
async function openTemplate(page: Page, svg: string): Promise<Locator> {
  const name = "image.folly.svg";
  await page.route("https://assets.no-mans-folly.com/templates/misc/*", (route) => {
    const headers = { "access-control-allow-origin": "*" };
    return route.request().url().endsWith("/index.json")
      ? route.fulfill({ headers, json: { [name]: "image.svg" } })
      : route.fulfill({ headers, contentType: "image/svg+xml", body: svg });
  });
  await page.getByText("Templates", { exact: true }).click();
  await page.getByRole("button", { name: "Misc" }).click();
  const item = page.getByTitle(name);
  // It isn't available until its thumbnail is loaded.
  await expect(item.locator("img")).toBeVisible();
  return item;
}

async function getCanvasCenter(page: Page): Promise<Point> {
  const { x, y, width, height } = (await page.getByTestId("app-canvas").boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** Counts frames in which the text is displayed from now on. */
function watchText(page: Page, text: string): Promise<JSHandle<{ count: number }>> {
  return page.evaluateHandle((text) => {
    const ret = { count: 0 };
    const check = () => {
      if (document.body.innerText.includes(text)) ret.count++;
      requestAnimationFrame(check);
    };
    check();
    return ret;
  }, text);
}

test("should delete the file of the sheet only when it's chosen", async ({ page }) => {
  const getSheetFiles = () =>
    page.evaluate(async () => {
      const folder: any = await (window as any).showDirectoryPicker();
      const names: string[] = [];
      for await (const name of folder.keys()) names.push(name);
      return names.filter((name) => name !== "assets" && name !== "diagram.folly");
    });
  await openLocalWorkspace(page, "folder");
  await addRectangle(page, A);
  await addSheet(page);
  await addRectangle(page, B);
  await addSheet(page);
  await addRectangle(page, C);
  await save(page);
  expect(await getSheetFiles()).toHaveLength(3);

  await deleteSheet(page, 3);
  await save(page);
  expect(await getSheetFiles()).toHaveLength(3);

  const sheetId = new URL(page.url()).searchParams.get("sheet");
  await addRectangle(page, C);
  await deleteSheet(page, 2, "Delete its file as well");
  await expect.poll(getSheetFiles).toHaveLength(2);
  await expectPainted(page, A);
  await save(page);
  expect(await getSheetFiles()).toHaveLength(2);
  expect(await getSheetFiles()).not.toContain(`${sheetId}.folly`);
});

test("should not offer to delete the file without a workspace", async ({ page }) => {
  await startWithoutWorkspace(page);
  await addSheet(page);
  await page.getByRole("button", { name: "Menu" }).first().click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("This action cannot be undone")).toBeVisible();
  await expect(page.getByText("its file")).toBeHidden();
});
