import { expect, Page, test } from "@playwright/test";
import * as Y from "yjs";
import { newFakeServices } from "../fakes/services.ts";
import { addRectangle, addSheet, expectPainted, selectSheet, startWithoutWorkspace } from "./support/app.ts";
import { connectFakeServices } from "./support/fakeServices.ts";

const A = { x: 400, y: 250 };
const B = { x: 800, y: 250 };

test.use({ viewport: { width: 1200, height: 800 } });

test("should undo AI edits after switching sheets", async ({ page }) => {
  await connectFakeServices(page, newFakeServices(), "user");
  const mcp = await routeLocalMcp(page);
  await startWithoutWorkspace(page);
  await addRectangle(page, A);
  await addRectangle(page, B);
  await connectLocalMcp(page);
  await expect.poll(() => mcp.getShapeCount()).toBe(2);
  const undo = page.getByRole("button", { name: "Undo AI edit" });
  const redo = page.getByRole("button", { name: "Redo AI edit" });

  mcp.deleteAllShapes();
  await expectPainted(page, A, false);
  await expect(undo).toBeVisible();

  await addSheet(page);
  await expect(undo).toBeHidden();
  await selectSheet(page, 1);
  await expectPainted(page, A, false);
  await undo.click();
  await expectPainted(page, A);
  await expectPainted(page, B);

  await selectSheet(page, 2);
  await expect(redo).toBeHidden();
  await selectSheet(page, 1);
  await redo.click();
  await expectPainted(page, A, false);
});

async function connectLocalMcp(page: Page) {
  await page.getByText("AI", { exact: true }).click();
  await page.getByPlaceholder("TOKEN").fill("token");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
}

/** Behaves as the local MCP server that edits the open sheet. */
async function routeLocalMcp(page: Page) {
  let doc = new Y.Doc();
  let sheetId = "";
  let send = (_data: unknown) => {};
  const getShapes = () => doc.getMap("shape_store");
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:/, (ws) => {
    send = (data) => ws.send(JSON.stringify(data));
    ws.onMessage((message) => {
      const data = JSON.parse(message.toString());
      if (data.type === "diagram-sync-req") {
        send({ ...data, type: "diagram-sync-res", author: "app" });
      } else if (data.type === "sheet-sync-req") {
        doc = new Y.Doc();
        Y.applyUpdate(doc, Buffer.from(data.update, "base64"));
        sheetId = data.id;
      }
    });
    send({ type: "initial", id: "app" });
  });

  return {
    getShapeCount: () => getShapes().size,
    deleteAllShapes() {
      const vector = Y.encodeStateVector(doc);
      doc.transact(() => getShapes().clear());
      const update = Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
      send({ type: "sheet-update", id: sheetId, update, sender: "mcp" });
    },
  };
}
