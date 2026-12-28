import { expect, Page, test } from "@playwright/test";
import * as Y from "yjs";
import { newFakeServices } from "../fakes/services.ts";
import { addRectangle, addSheet, expectPainted, selectSheet, startWithoutWorkspace } from "./support/app.ts";
import { connectFakeServices } from "./support/fakeServices.ts";

const A = { x: 400, y: 250 };
const B = { x: 800, y: 250 };

test.use({ viewport: { width: 1200, height: 800 } });

test("should tell that AI changed the sheet that isn't open, and undo it after opening the sheet", async ({ page }) => {
  await connectFakeServices(page, newFakeServices(), "user");
  const mcp = await routeLocalMcp(page);
  await startWithoutWorkspace(page);
  await addRectangle(page, A);
  await page.getByText("AI", { exact: true }).click();
  await page.getByPlaceholder("TOKEN").fill("token");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect.poll(mcp.getShapeCount).toBe(1);
  const sheetId = mcp.getOpenSheetId();
  const sheet1 = mcp.getDoc();
  await addSheet(page);
  await expect.poll(mcp.getOpenSheetId).not.toBe(sheetId);
  await addRectangle(page, B);

  expect(await mcp.deleteAllShapes(sheetId, sheet1)).toMatchObject({ sheetId, saved: true });
  const mark = page.getByRole("img", { name: "AI changed this sheet" });
  const undo = page.getByRole("button", { name: "Undo AI edit" });
  await expect(mark).toBeVisible();
  await expect(page.getByText('AI changed "New Sheet".')).toBeVisible();
  await expect(undo).toBeHidden();
  const zoomOut = page.getByRole("button", { name: "Zoom out" });
  const zoomOutPosition = await zoomOut.boundingBox();
  await expectPainted(page, B);

  await page.getByRole("button", { name: "Open the sheet" }).click();
  await expectPainted(page, B, false);
  await expectPainted(page, A, false);
  await expect(mark).toBeHidden();
  await expect(page.getByText('AI changed "New Sheet".')).toBeHidden();

  const redo = page.getByRole("button", { name: "Redo AI edit" });
  const getPositions = () => Promise.all([undo, redo, zoomOut].map((button) => button.boundingBox()));
  const positions = await getPositions();
  expect(positions[2]).toEqual(zoomOutPosition);
  await expect(redo).toBeDisabled();
  await undo.click();
  await expectPainted(page, A);
  await expect(undo).toBeDisabled();
  expect(await getPositions(), "buttons stay in place").toEqual(positions);
  await redo.click();
  await expectPainted(page, A, false);
  expect(await getPositions(), "buttons stay in place").toEqual(positions);
  await undo.click();
  await expectPainted(page, A);

  await selectSheet(page, 2);
  await expectPainted(page, B);
  await selectSheet(page, 1);
  await expectPainted(page, A);
  await expect(redo).toBeHidden();
});

test("should let AI add a sheet and draw on it without moving the user to it", async ({ page }) => {
  await connectFakeServices(page, newFakeServices(), "user");
  const mcp = await routeLocalMcp(page);
  await startWithoutWorkspace(page);
  await addRectangle(page, A);
  await page.getByText("AI", { exact: true }).click();
  await page.getByPlaceholder("TOKEN").fill("token");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect.poll(mcp.getShapeCount).toBe(1);
  const openSheetId = mcp.getOpenSheetId();
  const drawing = Y.encodeStateAsUpdate(mcp.getDoc());
  await addRectangle(page, B);

  const { sheetId } = await mcp.addSheet("Drawn by AI");
  expect(await mcp.updateSheet(sheetId, drawing)).toMatchObject({ sheetId, saved: true });
  await expect(page.getByText('AI changed "Drawn by AI".')).toBeVisible();
  expect(mcp.getOpenSheetId()).toBe(openSheetId);
  await expectPainted(page, B);

  await page.getByRole("button", { name: "Open the sheet" }).click();
  await expectPainted(page, B, false);
  await expectPainted(page, A);
});

/** Behaves as the local MCP server. */
async function routeLocalMcp(page: Page) {
  let doc = new Y.Doc();
  let openSheetId = "";
  let send = (_data: unknown) => {};
  let onResponse = (_data: unknown) => {};
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:/, (ws) => {
    send = (data) => ws.send(JSON.stringify(data));
    ws.onMessage((message) => {
      const data = JSON.parse(message.toString());
      if (data.type === "diagram-sync-req") {
        send({ ...data, type: "diagram-sync-res", author: "app" });
      } else if (data.type === "sheet-sync-req") {
        doc = new Y.Doc();
        Y.applyUpdate(doc, Buffer.from(data.update, "base64"));
        openSheetId = data.id;
      } else if (data.type === "local-mcp-sheet-res") {
        onResponse(data);
      }
    });
    send({ type: "initial", id: "app" });
  });

  function request(data: object): Promise<any> {
    const response = new Promise((resolve) => (onResponse = resolve));
    send({ type: "local-mcp-sheet-req", id: "1", ...data });
    return response;
  }
  const updateSheet = (sheetId: string, update: Uint8Array) =>
    request({ action: "update", sheetId, update: Buffer.from(update).toString("base64") });

  return {
    updateSheet,
    addSheet: (name: string) => request({ action: "add", name, background: true }),
    getDoc: () => doc,
    getOpenSheetId: () => openSheetId,
    getShapeCount: () => doc.getMap("shape_store").size,
    deleteAllShapes(sheetId: string, sheetDoc: Y.Doc) {
      const vector = Y.encodeStateVector(sheetDoc);
      sheetDoc.getMap("shape_store").clear();
      return updateSheet(sheetId, Y.encodeStateAsUpdate(sheetDoc, vector));
    },
  };
}
