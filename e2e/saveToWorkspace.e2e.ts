import { expect, Page, test } from "@playwright/test";

test("should merge the diagram received via the room into the folder that already has it", async ({
  page,
  baseURL,
}) => {
  // Avoid depending on external services such as Google APIs.
  await page.route(
    (url) => url.origin !== new URL(baseURL!).origin,
    (route) => route.abort(),
  );
  await mockLocalFolder(page);
  const requestedSheetIds = await mockRoom(page);
  await page.setViewportSize({ width: 1200, height: 800 });

  // Prepare the folder. Its sheet has a shape.
  await page.goto("/");
  await page.getByRole("button", { name: "Local folder" }).click();
  await expect(page.getByText("Synched")).toBeVisible();
  await page.getByRole("button", { name: "shapes" }).click();
  await page.locator('[data-type="rectangle"]').click();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Synched")).toBeVisible();
  const [name] = (await getFileNames(page)).filter((n) => n.endsWith(".folly") && n !== "diagram.folly");
  const original = await readFile(page, name);
  expect(original.length).toBeGreaterThan(100);

  // Join the room without the workspace. The host doesn't provide the content of the sheet.
  await page.goto("/");
  await page.getByRole("button", { name: "Start with no workspace" }).click();
  await page.getByText("Realtime", { exact: true }).click();
  await page.getByPlaceholder("ROOM_ID").fill("room");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect.poll(() => requestedSheetIds).toContain(name.replace(".folly", ""));
  expect(await getCenterAlpha(page)).toBe(0);

  const save = async () => {
    await page.getByRole("button", { name: "No workspace" }).click();
    await page.getByRole("button", { name: "Save & Open workspace" }).click();
    await page.getByRole("button", { name: "Local folder" }).click();
  };

  await test.step("nothing changes when the file can't be loaded", async () => {
    await page.evaluate((name) => ((window as any).unreadableFile = name), name);
    await save();
    await expect(page.getByText("couldn't be saved to the workspace")).toBeVisible();
    expect(await readFile(page, name)).toEqual(original);
    await page.evaluate(() => ((window as any).unreadableFile = undefined));
  });

  await test.step("the content of the file remains", async () => {
    await page.getByRole("button", { name: "Local folder" }).click();
    await expect(page.getByText("Synched")).toBeVisible({ timeout: 10000 });
    await expect.poll(() => getCenterAlpha(page)).toBe(255);
    expect(await readFile(page, name)).toEqual(original);
  });
});

/** The shape is at the center of the canvas when nothing covers it. */
function getCenterAlpha(page: Page): Promise<number> {
  return page
    .getByTestId("app-canvas")
    .evaluate((elm) => (elm as HTMLCanvasElement).getContext("2d")!.getImageData(600, 400, 1, 1).data[3]);
}

/**
 * The host of the room has the same diagram as the one in the folder.
 * Returns IDs of sheets the app requests. The host doesn't respond to these requests.
 */
async function mockRoom(page: Page): Promise<string[]> {
  const requestedSheetIds: string[] = [];
  await page.routeWebSocket(/\/room\?/, (ws) => {
    ws.onMessage(async (message) => {
      const data = JSON.parse(message.toString());
      if (data.type === "sheet-sync-req") requestedSheetIds.push(data.id);
      if (data.type !== "diagram-sync-req") return;
      const update = Buffer.from(await readFile(page, "diagram.folly")).toString("base64");
      ws.send(JSON.stringify({ type: "diagram-open", id: "host-diagram", update, author: "me" }));
    });
    ws.send(JSON.stringify({ type: "initial", id: "me" }));
    ws.send(JSON.stringify({ type: "room", count: 2 }));
  });
  return requestedSheetIds;
}

/**
 * Uses the private file system of the browser as the local folder.
 * The app can't read the file whose name is set to "unreadableFile".
 */
async function mockLocalFolder(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.showDirectoryPicker = () => navigator.storage.getDirectory();
    w.getFileNames = async () => {
      const names: string[] = [];
      for await (const name of ((await navigator.storage.getDirectory()) as any).keys()) names.push(name);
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
  });
}

function getFileNames(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).getFileNames());
}

function readFile(page: Page, name: string): Promise<number[]> {
  return page.evaluate((name) => (window as any).readFile(name), name);
}
