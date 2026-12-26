import { expect, Page, test } from "@playwright/test";
import { FakeServices, newFakeServices } from "../fakes/services.ts";
import {
  addRectangle,
  addSheet,
  dropImage,
  expectPainted,
  expectRed,
  expectWorkspaceOpen,
  joinRoom,
  leaveRoom,
  openSaveDialog,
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
