// @vitest-environment node
import { afterEach, describe, expect, test } from "vitest";
import { createServer, type AddressInfo } from "node:net";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { AppBridge, newAppBridge } from "./appBridge";
import { getLocalMcpProtocols } from "../composables/realtime/localMcp";
import { RTMessageData } from "../composables/realtime/core";
import { newSheetStore } from "../stores/sheets";
import { stringToUint8Array, uint8ArrayToString } from "../utils/yjs";

const ORIGIN = "https://app.example.com";
const TOKEN = "valid-token";

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn());
});

async function getFreePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

async function loadAsset(id: string) {
  if (id === "error") throw new Error("offline");
  return id === "icon" ? { data: "PHN2Zy8+", type: "image/svg+xml" } : undefined;
}

async function startBridge(port?: number): Promise<{ bridge: AppBridge; port: number }> {
  const p = port ?? (await getFreePort());
  const bridge = newAppBridge({ port: p, token: TOKEN, allowedOrigins: [ORIGIN], requestTimeout: 200, loadAsset });
  cleanups.push(bridge.close);
  await bridge.listen();
  return { bridge, port: p };
}

async function connect(port: number, token = TOKEN, origin: string | undefined = ORIGIN): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, getLocalMcpProtocols(token), { origin });
  cleanups.push(() => ws.terminate());
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

/**
 * Behaves as the app that has two sheets and opens the first one.
 */
async function connectApp(port: number, respondSheet = true) {
  const diagram = new Y.Doc();
  const sheetStore = newSheetStore({ ydoc: diagram });
  sheetStore.addEntity({ id: "s0", findex: "a", name: "Sheet 0" });
  sheetStore.addEntity({ id: "s1", findex: "b", name: "Sheet 1" });
  const sheet = new Y.Doc();
  sheet.getMap("test").set("key", 1);

  const ws = await connect(port);
  const send = (data: RTMessageData) => ws.send(JSON.stringify(data));
  const encode = (doc: Y.Doc) => uint8ArrayToString(Y.encodeStateAsUpdate(doc));
  ws.on("message", (raw) => {
    const data = JSON.parse(raw.toString()) as RTMessageData;
    if (data.type === "diagram-sync-res") send({ type: "sheet-sync-req", id: "s0", update: encode(sheet) });
    if (data.type === "sheet-sync-req" && respondSheet) {
      send({ type: "sheet-sync-res", id: data.id, update: encode(sheet), author: data.sender });
    }
    if (data.type === "local-mcp-svg-req" && respondSheet) {
      const result = data.shapeIds ? { error: "Shape not found" } : { svg: `<svg>${data.sheetId}</svg>` };
      send({ type: "local-mcp-svg-res", id: data.id, ...result });
    }
    if (data.type === "local-mcp-preview-req" && respondSheet) {
      const { id, area } = data;
      const preview = { data: "aa", mimeType: "image/png", area: area!, scale: 1, size: { width: 1, height: 1 } };
      send({ type: "local-mcp-preview-res", id, ...(area ? { preview } : { error: "The sheet is empty" }) });
    }
    if (data.type === "local-mcp-sheet-req" && respondSheet) {
      const { id, action } = data;
      if (action === "open") send({ type: "sheet-sync-req", id: data.sheetId, update: encode(sheet) });
      send({
        type: "local-mcp-sheet-res",
        id,
        ...(action === "add"
          ? { sheetId: `new ${data.name}` }
          : action === "open"
            ? { sheetId: data.sheetId }
            : action === "update" && data.sheetId === "s1"
              ? { sheetId: data.sheetId, saved: true }
              : { error: "Sheet not found" }),
      });
    }
    if (data.type === "local-mcp-text-size-req" && respondSheet) {
      const result = data.doc.length > 0 ? { size: { width: data.maxWidth, height: 20 } } : { error: "Not ready" };
      send({ type: "local-mcp-text-size-res", id: data.id, ...result });
    }
    if (data.type === "sheet-update") Y.applyUpdate(sheet, stringToUint8Array(data.update!));
  });
  send({ type: "diagram-sync-req", id: "d", update: encode(diagram) });
  return { ws, send, sheet };
}

describe("newAppBridge", () => {
  test("should reject connections having invalid token or origin", async () => {
    const { bridge, port } = await startBridge();
    await expect(connect(port, "wrong-token")).rejects.toThrow("401");
    await expect(connect(port, TOKEN, "https://evil.example.com")).rejects.toThrow("401");
    const noOrigin = new WebSocket(`ws://127.0.0.1:${port}`, getLocalMcpProtocols(TOKEN));
    await expect(new Promise((_, reject) => noOrigin.once("error", reject))).rejects.toThrow("401");
    expect(bridge.isConnected()).toBe(false);

    await connect(port);
    await expect.poll(() => bridge.isConnected()).toBe(true);
  });

  test("should exchange sheets with the app", async () => {
    const { bridge, port } = await startBridge();
    expect(() => bridge.getSheets()).toThrow("isn't connected");
    const app = await connectApp(port);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    expect(bridge.getSheets().sheets.map((s) => s.name)).toEqual(["Sheet 0", "Sheet 1"]);

    const doc = await bridge.fetchSheetDoc("s0");
    expect(doc.getMap("test").get("key")).toBe(1);
    doc.getMap("test").set("key", 2);
    bridge.sendSheetUpdate("s0", Y.encodeStateAsUpdate(doc));
    await expect.poll(() => app.sheet.getMap("test").get("key")).toBe(2);

    app.send({ type: "sheet-sync-req", id: "s1", update: "" });
    await expect.poll(() => bridge.getSheets().openSheetId).toBe("s1");
  });

  test("should save assets and wait for the result when the sheet isn't open", async () => {
    const { bridge, port } = await startBridge();
    const { ws } = await connectApp(port);
    const assets: string[] = [];
    ws.on("message", (raw) => {
      const data = JSON.parse(raw.toString()) as RTMessageData;
      if (data.type === "asset-res") assets.push(data.id);
    });
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    // The app requests them by itself when the sheet is open.
    await bridge.saveAssets("s0", ["icon"]);
    await bridge.saveAssets("s1", ["icon", "icon"]);
    expect(await bridge.sendSheetUpdate("s1", new Uint8Array([0, 0]))).toEqual({ saved: true });
    expect(assets).toEqual(["icon"]);
    // Old apps don't have this action.
    await expect(bridge.sendSheetUpdate("s2", new Uint8Array([0, 0]))).rejects.toThrow("Sheet not found");
  });

  test("should request SVG to the app", async () => {
    const { bridge, port } = await startBridge();
    await connectApp(port);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    await expect(bridge.fetchSvg("s0")).resolves.toBe("<svg>s0</svg>");
    await expect(bridge.fetchSvg("s0", ["x"])).rejects.toThrow("Shape not found");
  });

  test("should request the preview to the app", async () => {
    const { bridge, port } = await startBridge();
    await connectApp(port);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    const area = { x: 1, y: 2, width: 3, height: 4 };
    await expect(bridge.fetchPreview("s0", { area })).resolves.toMatchObject({ data: "aa", area });
    await expect(bridge.fetchPreview("s0")).rejects.toThrow("The sheet is empty");
  });

  test("should request changes of sheets to the app", async () => {
    const { bridge, port } = await startBridge();
    const app = await connectApp(port);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    const received: RTMessageData[] = [];
    app.ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    await expect(bridge.addSheet("a", { nextTo: "s0", background: true })).resolves.toBe("new a");
    expect(received).toMatchObject([{ action: "add", name: "a", nextTo: "s0", background: true }]);
    await expect(bridge.openSheet("s1")).resolves.toBe("s1");
    expect(bridge.getSheets().openSheetId).toBe("s1");
    await expect(bridge.renameSheet("x", "a")).rejects.toThrow("Sheet not found");
  });

  test("should provide assets that the app requests", async () => {
    const { bridge, port } = await startBridge();
    const app = await connectApp(port);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    const received: RTMessageData[] = [];
    app.ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    ["error", "unknown", "icon"].forEach((id) => app.send({ type: "asset-req", id }));
    await expect.poll(() => received.length).toBe(1);
    expect(received[0]).toEqual({ type: "asset-res", id: "icon", asset: "PHN2Zy8+", fileType: "image/svg+xml" });
  });

  test("should request text size to the app", async () => {
    const { bridge, port } = await startBridge();
    await connectApp(port);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    const doc = [{ insert: "a\n" }];
    await expect(Promise.all([bridge.measureText(doc, 10), bridge.measureText(doc, 30)])).resolves.toEqual([
      { width: 10, height: 20 },
      { width: 30, height: 20 },
    ]);
    await expect(bridge.measureText([], 10)).rejects.toThrow("Not ready");
  });

  test("should reject requests when the app doesn't respond or is disconnected", async () => {
    const { bridge, port } = await startBridge();
    const app = await connectApp(port, false);
    await expect.poll(() => bridge.isConnected() && bridge.getSheets().openSheetId).toBe("s0");
    await expect(bridge.fetchSheetDoc("s0")).rejects.toThrow("in time");

    const request = expect(bridge.fetchSheetDoc("s0")).rejects.toThrow("disconnected");
    app.ws.close();
    // The app may have applied the change before the disconnection.
    const update = expect(bridge.sendSheetUpdate("s1", new Uint8Array([0, 0]))).rejects.toThrow(
      "disconnected. The change may have been applied",
    );
    await Promise.all([request, update]);
    expect(bridge.isConnected()).toBe(false);
  });

  test("should replace the old connection with the new one", async () => {
    const { bridge, port } = await startBridge();
    const app = await connectApp(port);
    const closed = new Promise((resolve) => app.ws.once("close", resolve));
    await connectApp(port);
    await closed;
    expect(bridge.isConnected()).toBe(true);
  });

  test("should be able to listen again after the port is released", async () => {
    const { bridge: other, port } = await startBridge();
    const bridge = newAppBridge({ port, token: TOKEN, allowedOrigins: [ORIGIN] });
    cleanups.push(bridge.close);
    await expect(bridge.listen()).rejects.toThrow("already in use");
    other.close();
    await expect
      .poll(() =>
        bridge.listen().then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
  });
});
