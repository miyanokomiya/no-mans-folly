import { expect, Page, test } from "@playwright/test";
import { FakeServices, newFakeServices } from "../fakes/services.ts";
import {
  addRectangle,
  addSheet,
  expectPainted,
  joinRoom,
  openDriveWorkspace,
  save,
  selectSheet,
  startWithoutWorkspace,
} from "./support/app.ts";
import { connectFakeServices, openAnotherBrowser } from "./support/fakeServices.ts";
import { FakeDriveFile, ROOT_ID } from "../fakes/drive.ts";

const HOST_FOLDER = "Host's folder";
const GUEST_FOLDER = "Guest's folder";
const A = { x: 400, y: 250 };
const B = { x: 800, y: 250 };
const C = { x: 400, y: 550 };

let services: FakeServices;
let guest: Page;

// Some of them wait for the interval of saving.
test.describe.configure({ timeout: 60000 });
test.use({ viewport: { width: 1200, height: 800 } });

test.beforeEach(async ({ page, browser }) => {
  services = newFakeServices();
  services.drive.addFolder(HOST_FOLDER);
  services.drive.addFolder(GUEST_FOLDER);
  await connectFakeServices(page, services, "host");
  guest = await openAnotherBrowser(browser, services, "guest");

  await openDriveWorkspace(page, HOST_FOLDER);
  await addRectangle(page, A);
  await save(page);
  await joinRoom(page, "room");
});

test.afterEach(() => guest.close());

test("should save changes made by the guest to the workspace of the host", async ({ page }) => {
  await startWithoutWorkspace(guest);
  await joinRoom(guest, "room");
  await expectPainted(guest, A);
  await addRectangle(guest, B);
  await addSheet(guest);
  await addRectangle(guest, C);

  await expectPainted(page, B);
  await expect(page.getByRole("link", { name: "2. New Sheet" })).toBeVisible();
  // The sheet that the host doesn't open is saved as well.
  await expect.poll(() => getFiles(HOST_FOLDER).length, { timeout: 20000 }).toBe(3);
  await expect(page.getByText("Synched")).toBeVisible({ timeout: 20000 });

  await openDriveWorkspace(page, HOST_FOLDER);
  await expectPainted(page, A);
  await expectPainted(page, B);
  await selectSheet(page, 2);
  await expectPainted(page, C);
});

test("should keep changes of the guest having no workspace", async () => {
  await guest.clock.install();
  await startWithoutWorkspace(guest);
  await joinRoom(guest, "room");
  await expectPainted(guest, A);
  await addRectangle(guest, B);
  await addSheet(guest);
  await addRectangle(guest, C);

  // Longer than any interval of saving.
  await guest.clock.runFor(70000);
  await expectPainted(guest, C);
  await selectSheet(guest, 1);
  await expectPainted(guest, A);
  await expectPainted(guest, B);
  await selectSheet(guest, 2);
  await expectPainted(guest, C);
});

test("should close the workspace of the guest without changing its files", async ({ page }) => {
  await openDriveWorkspace(guest, GUEST_FOLDER);
  await addRectangle(guest, B);
  await save(guest);
  const original = getFiles(GUEST_FOLDER);

  await test.step("declining it leaves the room", async () => {
    const message = answerDialog(guest, false);
    await joinRoom(guest, "room");
    expect(await message).toContain("Opening the remote diagram will close the current one");
    await expect(guest.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    await expect(guest.getByText("Synched")).toBeVisible();
    await expectPainted(guest, B);
    await expectPainted(guest, A, false);
  });

  await test.step("accepting it opens the diagram of the room", async () => {
    const message = answerDialog(guest, true);
    await guest.getByRole("button", { name: "Connect", exact: true }).click();
    await message;
    await expectPainted(guest, A);
    await expectPainted(guest, B, false);
    await expect(guest.getByText("No workspace")).toBeVisible();
  });

  await addRectangle(guest, C);
  await expectPainted(page, C);
  // Longer than the interval of saving.
  await guest.waitForTimeout(6000);
  expect(getFiles(GUEST_FOLDER)).toEqual(original);
});

/** Files of the diagram and its sheets. */
function getFiles(folderName: string): FakeDriveFile[] {
  const folder = services.drive.getChildren(ROOT_ID).find((f) => f.name === folderName)!;
  return services.drive.getChildren(folder.id).filter((f) => f.name.endsWith(".folly"));
}

function answerDialog(page: Page, accept: boolean): Promise<string> {
  return new Promise((resolve) => {
    page.once("dialog", async (dialog) => {
      resolve(dialog.message());
      await (accept ? dialog.accept() : dialog.dismiss());
    });
  });
}
