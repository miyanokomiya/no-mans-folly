import { expect, test } from "@playwright/test";
import { ROOT_ID } from "../fakes/drive.ts";
import { FakeServices, newFakeServices } from "../fakes/services.ts";
import {
  addRectangle,
  addSheet,
  deleteSheet,
  dropImage,
  expectPainted,
  expectRed,
  expectWorkspaceOpen,
  getDrivePicker,
  joinRoom,
  leaveRoom,
  openDriveWorkspace,
  openSaveDialog,
  pickDriveFolder,
  save,
  selectSheet,
  startWithoutWorkspace,
  watchButton,
} from "./support/app.ts";
import { connectFakeServices, openAnotherBrowser } from "./support/fakeServices.ts";

const FOLDER = "My folder";
const A = { x: 400, y: 250 };
const B = { x: 800, y: 250 };
const C = { x: 400, y: 550 };

let services: FakeServices;

// Some of them wait for the interval of saving.
test.describe.configure({ timeout: 60000 });
test.use({ viewport: { width: 1200, height: 800 } });

test.beforeEach(async ({ page }) => {
  services = newFakeServices();
  services.drive.addFolder(FOLDER);
  await connectFakeServices(page, services, "user");
});

test("should save sheets and assets to Google Drive", async ({ page }) => {
  const statuses: number[] = [];
  page.on("response", (res) => {
    if (res.url().startsWith("https://www.googleapis.com/")) statuses.push(res.status());
  });
  await openDriveWorkspace(page, FOLDER);
  // The app retries with a new token, so that using a wrong one wouldn't be noticed otherwise.
  expect(statuses).toContain(200);
  expect(statuses).not.toContain(401);

  await addRectangle(page, A);
  await addSheet(page);
  await addRectangle(page, B);
  await dropImage(page, C);
  // Wait for the interval of saving rather than saving by hand.
  await expect(page.getByText("Pending...")).toBeVisible();
  await expect(page.getByText("Synched")).toBeVisible({ timeout: 20000 });

  await openDriveWorkspace(page, FOLDER);
  await expectPainted(page, A);
  await expectPainted(page, B, false);
  await selectSheet(page, 2);
  await expectPainted(page, B);
  await expectRed(page, C);
  await expectPainted(page, A, false);
});

test("should save changes made while offline after going back online", async ({ page }) => {
  await openDriveWorkspace(page, FOLDER);
  await addSheet(page);
  await addRectangle(page, B);
  await save(page);
  await selectSheet(page, 1);
  await expectPainted(page, B, false);

  services.patchClient("user", { offline: true });
  await addRectangle(page, A);
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Failed to sync")).toBeVisible();

  await test.step("the header tells that the previous sheet hasn't been saved", async () => {
    await addSheet(page);
    await expect(page.getByText("Pending...")).toBeVisible();
  });

  await test.step("the sheet having a file can't be loaded", async () => {
    // The new sheet has been added next to the first one.
    await selectSheet(page, 3);
    await expect(page.getByRole("alert")).toContainText("This sheet couldn't be loaded");
  });

  services.patchClient("user", { offline: false });
  await page.getByRole("button", { name: "Try again" }).click();
  await expectPainted(page, B);
  await expect(page.getByText("Synched")).toBeVisible({ timeout: 30000 });

  await openDriveWorkspace(page, FOLDER);
  await selectSheet(page, 1);
  await expectPainted(page, A);
});

test("should ask to sign in again when the access expires, then save changes", async ({ page }) => {
  await openDriveWorkspace(page, FOLDER);
  await addRectangle(page, A);
  await save(page);

  await test.step("the token is refreshed as long as the user is signed in", async () => {
    services.drive.expireTokens();
    await addRectangle(page, B);
    await save(page);
  });

  services.patchClient("user", { signedIn: false });
  services.drive.expireTokens();
  await addRectangle(page, C);
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Auth expired.")).toBeVisible();

  services.patchClient("user", { signedIn: true });
  await expect(page.getByText("Synched")).toBeVisible({ timeout: 20000 });
  await openDriveWorkspace(page, FOLDER);
  await expectPainted(page, A);
  await expectPainted(page, B);
  await expectPainted(page, C);
});

test("should merge the diagram into the folder that has another version of it", async ({ page, browser }) => {
  const D = { x: 800, y: 550 };
  await openDriveWorkspace(page, FOLDER);
  await addRectangle(page, A);
  await dropImage(page, C);
  await save(page);
  const [folder] = services.drive.getChildren(ROOT_ID);
  services.drive.copyFolder(folder.id, "Copy");

  // The diagram is received via the room, because it has to be the same one as the folder has.
  await joinRoom(page, "room");
  const guest = await openAnotherBrowser(browser, services, "guest");
  await startWithoutWorkspace(guest);
  await joinRoom(guest, "room");
  await expectPainted(guest, A);
  await expectRed(guest, C);
  await leaveRoom(guest);
  await addRectangle(guest, B);

  await openDriveWorkspace(page, "Copy");
  await addRectangle(page, D);
  await save(page);

  await test.step("the dialog stays open when the folder picker is canceled", async () => {
    await openSaveDialog(guest);
    await guest.getByRole("button", { name: "Google Drive" }).click();
    await getDrivePicker(guest).getByRole("button", { name: "Cancel" }).click();
    await expect(getDrivePicker(guest)).toBeHidden();
    await expect(guest.getByRole("button", { name: "Google Drive" })).toBeEnabled();
  });

  await guest.getByRole("button", { name: "Google Drive" }).click();
  await pickDriveFolder(guest, "Copy");
  await expect(guest.getByText("Synched")).toBeVisible({ timeout: 20000 });

  for (const reload of [false, true]) {
    if (reload) await openDriveWorkspace(guest, "Copy");
    for (const p of [A, B, D]) await expectPainted(guest, p);
    await expectRed(guest, C);
  }
});

test("should not show the dialog again after choosing a folder unless it fails", async ({ page }) => {
  await page.goto("/");
  const dialog = page.locator("dialog[open]", { hasText: "Start with no workspace" });
  await page.getByRole("button", { name: "Google Drive" }).click();
  await expect(getDrivePicker(page).getByRole("button", { name: FOLDER })).toBeVisible();
  await expect(dialog).toBeHidden();

  await test.step("it shows up again when the folder can't be opened", async () => {
    services.drive.failure = () => 500;
    await pickDriveFolder(page, FOLDER);
    await expect(dialog).toBeVisible();
    services.drive.failure = undefined;
  });

  await page.getByRole("button", { name: "Google Drive" }).click();
  await expect(getDrivePicker(page).getByRole("button", { name: FOLDER })).toBeVisible();
  // Make it take long enough to be noticed.
  services.drive.latency = 300;
  const shown = await watchButton(page, "Start with no workspace");
  await pickDriveFolder(page, FOLDER);
  await expectWorkspaceOpen(page);
  expect(await shown.evaluate((v) => v.count)).toBe(0);

  await test.step("the dialog for saving behaves in the same way", async () => {
    services.drive.latency = 0;
    await startWithoutWorkspace(page);
    await addRectangle(page, B);
    await openSaveDialog(page);
    await page.getByRole("button", { name: "Google Drive" }).click();
    await expect(getDrivePicker(page).getByRole("button", { name: FOLDER })).toBeVisible();
    services.drive.latency = 300;
    const shown = await watchButton(page, "Google Drive");
    await pickDriveFolder(page, FOLDER);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.getByText("Synched")).toBeVisible({ timeout: 20000 });
    expect(await shown.evaluate((v) => v.count)).toBe(0);
  });
  await expectPainted(page, B);
});

test("should open the workspace after signing in", async ({ page }) => {
  services.patchClient("user", { signedIn: false });
  await page.goto("/");
  const cameBack = page.waitForEvent("load");
  await page.getByRole("button", { name: "Google Drive" }).click();
  await cameBack;
  await expect(page.getByRole("button", { name: "Google Drive" })).toBeVisible();
  expect(services.getClient("user").signedIn).toBe(true);
  await openDriveWorkspace(page, FOLDER);
});

test("should merge changes made by others who open the same folder", async ({ page, browser }) => {
  await openDriveWorkspace(page, FOLDER);
  await addRectangle(page, A);
  await save(page);
  const other = await openAnotherBrowser(browser, services, "other");
  await openDriveWorkspace(other, FOLDER);
  await expectPainted(other, A);

  await addRectangle(page, B);
  await save(page);
  await addRectangle(other, C);
  await save(other);

  await openDriveWorkspace(page, FOLDER);
  for (const p of [A, B, C]) await expectPainted(page, p);
});

test("should move the file of the deleted sheet to the trash only when it's chosen", async ({ page }) => {
  const [folder] = services.drive.getChildren(ROOT_ID);
  const getSheetFiles = () =>
    services.drive
      .getChildren(folder.id)
      .map((f) => f.name)
      .filter((name) => name.endsWith(".folly") && name !== "diagram.folly");
  await openDriveWorkspace(page, FOLDER);
  await addRectangle(page, A);
  for (const p of [B, C]) {
    await addSheet(page);
    await addRectangle(page, p);
  }
  await save(page);
  expect(getSheetFiles()).toHaveLength(3);

  await test.step("the file stays by default", async () => {
    await deleteSheet(page, 3);
    await save(page);
    expect(getSheetFiles()).toHaveLength(3);
    expect(services.drive.getTrash()).toHaveLength(0);
  });

  const sheetId = new URL(page.url()).searchParams.get("sheet");
  await test.step("the change that isn't saved yet doesn't bring the file back", async () => {
    await addRectangle(page, C);
    await deleteSheet(page, 2, "Move its file to the trash as well");
    await expect.poll(() => services.drive.getTrash().map((f) => f.name)).toEqual([`${sheetId}.folly`]);
    await expectPainted(page, A);
    await save(page);
    expect(getSheetFiles()).toHaveLength(2);
    expect(getSheetFiles()).not.toContain(`${sheetId}.folly`);
  });

  await openDriveWorkspace(page, FOLDER);
  await expectPainted(page, A);
  await expect(page.getByRole("button", { name: "Menu" })).toHaveCount(1);
});

test("should tell that the file remains when it can't be moved to the trash", async ({ page }) => {
  await openDriveWorkspace(page, FOLDER);
  await addSheet(page);
  await addRectangle(page, A);
  await save(page);
  // Only owners can do it.
  services.drive.failure = ({ type }) => (type === "trash" ? 403 : undefined);
  await deleteSheet(page, 2, "Move its file to the trash as well");
  await expect(page.getByText("Only its owner can move it to the trash.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Menu" })).toHaveCount(1);
});
