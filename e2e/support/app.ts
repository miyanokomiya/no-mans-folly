import { expect, JSHandle, Locator, Page } from "@playwright/test";

export interface Point {
  x: number;
  y: number;
}

/** Opens the folder of the fake Google Drive on the first dialog. */
export async function openDriveWorkspace(page: Page, folderName: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Google Drive" }).click();
  await pickDriveFolder(page, folderName);
  await expectWorkspaceOpen(page);
}

export async function expectWorkspaceOpen(page: Page) {
  // The header says "Synched" even while the diagram is being loaded.
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByText("Synched")).toBeVisible();
}

export async function pickDriveFolder(page: Page, folderName: string) {
  await getDrivePicker(page).getByRole("button", { name: folderName, exact: true }).click();
}

export function getDrivePicker(page: Page): Locator {
  return page.getByRole("dialog", { name: "Fake Google Drive" });
}

export async function openSaveDialog(page: Page) {
  await page.getByRole("button", { name: "No workspace" }).click();
  await page.getByRole("button", { name: "Save & Open workspace" }).click();
}

export async function startWithoutWorkspace(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Start with no workspace" }).click();
}

export async function joinRoom(page: Page, roomId: string) {
  const input = page.getByPlaceholder("ROOM_ID");
  // The browser remembers the open panel.
  if (!(await input.isVisible())) await page.getByText("Realtime", { exact: true }).click();
  await input.fill(roomId);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
}

export async function leaveRoom(page: Page) {
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
}

/** Saves changes without waiting for the interval. */
export async function save(page: Page) {
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Synched")).toBeVisible();
}

/** Drags a rectangle from the toolbar. Its center comes to the point. */
export async function addRectangle(page: Page, p: Point) {
  const item = page.locator('[data-type="rectangle"]');
  if (!(await item.isVisible())) await page.getByRole("button", { name: "shapes" }).click();
  await item.hover();
  await page.mouse.down();
  await page.mouse.move(p.x, p.y, { steps: 10 });
  await page.mouse.up();
  await expectPainted(page, p);
}

export async function addSheet(page: Page) {
  const url = page.url();
  await page.getByRole("button", { name: "Add Sheet" }).click();
  await expect(page).not.toHaveURL(url);
}

/** "index" starts with 1. Set "fileOption" to choose the option that also deletes the file. */
export async function deleteSheet(page: Page, index: number, fileOption?: string) {
  await page
    .getByRole("button", { name: "Menu" })
    .nth(index - 1)
    .click();
  await page.getByRole("button", { name: "Delete" }).click();
  const dialog = page.locator("dialog[open]", { hasText: "Delete sheet" });
  if (fileOption) await dialog.getByRole("checkbox", { name: fileOption, checked: false }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
}

/** "index" starts with 1, as it's displayed. */
export async function selectSheet(page: Page, index: number) {
  await page.getByRole("link", { name: `${index}. New Sheet` }).click();
}

export async function expectPainted(page: Page, p: Point, painted = true) {
  await expect.poll(() => getColor(page, p).then((c) => c[3] === 255), { timeout: 10000 }).toBe(painted);
}

/**
 * RGBA of the point. The canvas is transparent where nothing is drawn.
 */
export function getColor(page: Page, p: Point): Promise<number[]> {
  return page.getByTestId("app-canvas").evaluate((elm, { x, y }) => {
    const ctx = (elm as HTMLCanvasElement).getContext("2d")!;
    return Array.from(ctx.getImageData(x, y, 1, 1).data);
  }, p);
}

/** Drops a red image on the canvas. Its center comes to the point. */
export async function dropImage(page: Page, p: Point) {
  const dataTransfer = await page.evaluateHandle(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 100, height: 100 });
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 100, 100);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!)));
    const ret = new DataTransfer();
    ret.items.add(new File([blob], "red.png", { type: "image/png" }));
    return ret;
  });
  // The top left of the image comes to where it's dropped.
  const position = { clientX: p.x - 50, clientY: p.y - 50 };
  await page.getByTestId("app-canvas").dispatchEvent("drop", { dataTransfer, ...position });
  await expectRed(page, p);
}

export async function expectRed(page: Page, p: Point) {
  await expect.poll(() => getColor(page, p), { timeout: 10000 }).toEqual([255, 0, 0, 255]);
}

/** Counts frames in which the button having the text is displayed from now on. */
export function watchButton(page: Page, text: string): Promise<JSHandle<{ count: number }>> {
  return page.evaluateHandle((text) => {
    const ret = { count: 0 };
    const check = () => {
      const buttons = Array.from(document.querySelectorAll("button"));
      if (buttons.some((b) => b.textContent === text && b.checkVisibility())) ret.count++;
      requestAnimationFrame(check);
    };
    check();
    return ret;
  }, text);
}
