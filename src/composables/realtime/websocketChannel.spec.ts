import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { stringToUint8Array, uint8ArrayToString } from "../../utils/yjs";
import { LOCAL_MCP_UPDATE_ORIGIN } from "./localMcp";

// The endpoint is derived from this when the module is loaded.
vi.stubEnv("API_HOST", "http://localhost/");
const {
  closeWSClient,
  getWebsocketClient,
  initLocalMcpClient,
  initWSClient,
  newWSChannel,
  requestAssetSync,
  watchLocalMcpRequests,
  watchLocalMcpSheetRequests,
  websocketAssetCallback,
  WS_UPDATE_ORIGIN,
} = await import("./websocketChannel");

class FakeWebSocket extends EventTarget {
  static list: FakeWebSocket[] = [];
  sent: any[] = [];
  closed = false;

  constructor(public url: string) {
    super();
    FakeWebSocket.list.push(this);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.closed = true;
  }

  open() {
    this.dispatchEvent(new Event("open"));
  }

  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  }
}

const mcp = { port: 47291, token: "token" };
const room = { canHost: true, roomId: "room" };

beforeEach(() => {
  FakeWebSocket.list = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
});
afterEach(() => {
  closeWSClient();
  vi.unstubAllGlobals();
});

function setupChannel(loadSheet: (id: string) => Promise<Y.Doc> = async () => new Y.Doc()) {
  const [diagramDoc, sheetDoc] = [new Y.Doc({ meta: { diagramId: "d" } }), new Y.Doc({ meta: { sheetId: "s" } })];
  const channel = newWSChannel({ diagramDoc, sheetDoc, loadSheet } as any);
  const origins: unknown[] = [];
  sheetDoc.on("update", (_, origin) => origins.push(origin));
  return { channel, origins };
}

function getUpdate() {
  const doc = new Y.Doc();
  doc.getMap("a").set("b", 1);
  return uint8ArrayToString(Y.encodeStateAsUpdate(doc));
}

describe("connections", () => {
  test.each([
    ["the room", () => initLocalMcpClient(mcp), () => initWSClient(room), "room"],
    ["the local MCP server", () => initWSClient(room), () => initLocalMcpClient(mcp), "local-mcp"],
  ])("should cancel the pending connection when %s is requested", async (_, connect0, connect1, kind) => {
    const first = connect0();
    const second = connect1();
    const [ws0, ws1] = FakeWebSocket.list;
    expect(ws0.closed).toBe(true);

    ws1.open();
    await second;
    // The browser can open it before processing "close".
    ws0.open();
    await expect(first).rejects.toThrow("canceled");
    expect(getWebsocketClient()?.kind).toBe(kind);
    expect(getWebsocketClient()?.client).toBe(ws1);
    expect(ws1.closed).toBe(false);
  });

  test("should cancel the pending connection when it's closed", async () => {
    const promise = initLocalMcpClient(mcp);
    closeWSClient();
    const [ws] = FakeWebSocket.list;
    expect(ws.closed).toBe(true);
    ws.dispatchEvent(new Event("error"));
    await expect(promise).rejects.toBeTruthy();
    expect(getWebsocketClient()).toBe(undefined);
  });

  test("should be able to connect again after a failure", async () => {
    const failed = initWSClient(room);
    FakeWebSocket.list[0].dispatchEvent(new Event("error"));
    await expect(failed).rejects.toBeTruthy();

    const promise = initWSClient(room);
    FakeWebSocket.list[1].open();
    await promise;
    expect(getWebsocketClient()?.client).toBe(FakeWebSocket.list[1]);
  });
});

describe("newWSChannel", () => {
  test("should tell updates of the local MCP server from ones of the room", async () => {
    const { channel, origins } = setupChannel();
    for (const connect of [() => initWSClient(room), () => initLocalMcpClient(mcp)]) {
      const promise = connect();
      const ws = FakeWebSocket.list.at(-1)!;
      ws.open();
      await promise;
      ws.receive({ type: "initial", id: "me" });
      ws.receive({ type: "sheet-update", id: "s", update: getUpdate(), sender: "x" });
    }
    expect(origins).toEqual([WS_UPDATE_ORIGIN, LOCAL_MCP_UPDATE_ORIGIN]);
    channel.close();
  });

  test.each([
    ["d", "d", true],
    ["other", "d", false],
    [undefined, "d", true],
    ["other", undefined, true],
  ])("should apply diagram updates unless they're for another diagram: %s, %s", async (id, diagramId, applied) => {
    const diagramDoc = new Y.Doc({ meta: { diagramId } });
    const sheetDoc = new Y.Doc({ meta: { sheetId: "s" } });
    const channel = newWSChannel({ diagramDoc, sheetDoc } as any);
    const onUpdate = vi.fn();
    diagramDoc.on("update", onUpdate);
    const promise = initWSClient(room);
    const [ws] = FakeWebSocket.list;
    ws.open();
    await promise;
    ws.receive({ type: "initial", id: "me" });
    ws.receive({ type: "diagram-update", id, update: getUpdate(), sender: "x" });
    ws.receive({ type: "diagram-sync-res", id, update: getUpdate(), sender: "x" });
    expect(onUpdate).toHaveBeenCalledTimes(applied ? 2 : 0);
    channel.close();
  });

  test("should not send a sheet to the new connection when it was requested by the old one", async () => {
    let resolveSheet!: (doc: Y.Doc) => void;
    const { channel } = setupChannel(() => new Promise((resolve) => (resolveSheet = resolve)));
    const first = initLocalMcpClient(mcp);
    const ws0 = FakeWebSocket.list[0];
    ws0.open();
    await first;
    ws0.receive({ type: "initial", id: "me" });
    ws0.receive({ type: "sheet-sync-req", id: "other", update: getUpdate(), sender: "x" });

    const second = initWSClient(room);
    const ws1 = FakeWebSocket.list[1];
    ws1.open();
    await second;
    resolveSheet(new Y.Doc());
    await new Promise((resolve) => setTimeout(resolve));
    expect(ws1.sent.filter((d) => d.type === "sheet-sync-res")).toEqual([]);
    channel.close();
  });

  test("should save the requested sheet only when the requester has changed it", async () => {
    const [diagramDoc, sheetDoc] = [new Y.Doc({ meta: { diagramId: "d" } }), new Y.Doc({ meta: { sheetId: "s" } })];
    const saveSheet = vi.fn();
    const update = getUpdate();
    const loadSheet = async (id: string) => {
      const doc = new Y.Doc();
      if (id === "same") Y.applyUpdate(doc, stringToUint8Array(update));
      return doc;
    };
    const channel = newWSChannel({ diagramDoc, sheetDoc, loadSheet, saveSheet } as any);
    const promise = initWSClient(room);
    const [ws] = FakeWebSocket.list;
    ws.open();
    await promise;
    ws.receive({ type: "initial", id: "me" });
    ws.receive({ type: "sheet-sync-req", id: "same", update, sender: "x" });
    ws.receive({ type: "sheet-sync-req", id: "changed", update, sender: "x" });
    await new Promise((resolve) => setTimeout(resolve));
    expect(ws.sent.filter((d) => d.type === "sheet-sync-res").map((d) => d.id)).toEqual(["same", "changed"]);
    expect(saveSheet.mock.calls).toEqual([["changed", stringToUint8Array(update)]]);
    channel.close();
  });

  test("should not respond with a sheet that couldn't be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [diagramDoc, sheetDoc] = [new Y.Doc({ meta: { diagramId: "d" } }), new Y.Doc({ meta: { sheetId: "s" } })];
    const loadSheet = () => Promise.reject(new Error("unreadable"));
    const saveSheet = vi.fn();
    const channel = newWSChannel({ diagramDoc, sheetDoc, sheetLoadFailed: true, loadSheet, saveSheet } as any);
    const promise = initLocalMcpClient(mcp);
    const [ws] = FakeWebSocket.list;
    ws.open();
    await promise;
    ws.receive({ type: "initial", id: "me" });
    ws.receive({ type: "sheet-sync-req", id: "s", update: getUpdate(), sender: "x" });
    ws.receive({ type: "sheet-sync-req", id: "other", update: getUpdate(), sender: "x" });
    await new Promise((resolve) => setTimeout(resolve));
    expect(ws.sent.filter((d) => d.type === "sheet-sync-res")).toEqual([]);

    // Updates are saved as they are, since the doc can't take ones depending on its content.
    ws.receive({ type: "sheet-update", id: "s", update: getUpdate(), sender: "x" });
    expect(saveSheet.mock.calls).toEqual([
      ["s", expect.any(Uint8Array)],
      ["s", expect.any(Uint8Array)],
    ]);
    channel.close();
  });
});

describe("watchLocalMcpRequests", () => {
  test("should respond only to the local MCP server", async () => {
    const preview = { data: "a", mimeType: "image/png", area: { x: 0, y: 0, width: 1, height: 1 }, scale: 1 };
    const createPreview = vi.fn(async (sheetId: string) => {
      if (sheetId !== "s") throw new Error("Switched");
      return { ...preview, size: { width: 1, height: 1 } };
    });
    const unwatch = watchLocalMcpRequests({ createPreview } as any);
    const request = async (connect: () => Promise<unknown>, sheetId: string) => {
      const promise = connect();
      const ws = FakeWebSocket.list.at(-1)!;
      ws.open();
      await promise;
      ws.receive({ type: "local-mcp-preview-req", id: "1", sheetId, area: preview.area });
      await new Promise((resolve) => setTimeout(resolve));
      return ws.sent.filter((data) => data.type === "local-mcp-preview-res");
    };

    expect(await request(() => initWSClient(room), "s")).toEqual([]);
    expect(createPreview).not.toHaveBeenCalled();
    expect(await request(() => initLocalMcpClient(mcp), "s")).toMatchObject([{ id: "1", preview }]);
    expect(createPreview).toHaveBeenCalledWith("s", { area: preview.area, shapeIds: undefined });
    expect(await request(() => initLocalMcpClient(mcp), "t")).toEqual([
      { type: "local-mcp-preview-res", id: "1", error: "Switched" },
    ]);
    unwatch();
  });
});

describe("watchLocalMcpSheetRequests", () => {
  test("should call the handler of each action only for the local MCP server", async () => {
    const handlers = {
      addSheet: vi.fn(async () => "new"),
      renameSheet: vi.fn(async () => {}),
      openSheet: vi.fn(async () => {
        throw new Error("Switched");
      }),
      updateUnopenedSheet: vi.fn(async () => ({ saved: true })),
    };
    const unwatch = watchLocalMcpSheetRequests(handlers);
    const request = async (connect: () => Promise<unknown>) => {
      const promise = connect();
      const ws = FakeWebSocket.list.at(-1)!;
      ws.open();
      await promise;
      ws.receive({ type: "local-mcp-sheet-req", id: "1", action: "add", name: "A", nextTo: "s", background: true });
      ws.receive({ type: "local-mcp-sheet-req", id: "2", action: "rename", sheetId: "s", name: "B" });
      ws.receive({ type: "local-mcp-sheet-req", id: "3", action: "open", sheetId: "s" });
      ws.receive({ type: "local-mcp-sheet-req", id: "4", action: "update", sheetId: "s", update: getUpdate() });
      await new Promise((resolve) => setTimeout(resolve));
      return ws.sent.filter((data) => data.type === "local-mcp-sheet-res");
    };

    expect(await request(() => initWSClient(room))).toEqual([]);
    expect(handlers.addSheet).not.toHaveBeenCalled();
    expect(await request(() => initLocalMcpClient(mcp))).toEqual(
      expect.arrayContaining([
        { type: "local-mcp-sheet-res", id: "1", sheetId: "new" },
        { type: "local-mcp-sheet-res", id: "2", sheetId: "s" },
        { type: "local-mcp-sheet-res", id: "3", error: "Switched" },
        { type: "local-mcp-sheet-res", id: "4", sheetId: "s", saved: true },
      ]),
    );
    expect(handlers.addSheet).toHaveBeenCalledWith("A", { nextTo: "s", background: true });
    expect(handlers.renameSheet).toHaveBeenCalledWith("s", "B");
    unwatch();
  });
});

describe("assets", () => {
  async function setup(saveAsset: (id: string, asset: Blob) => Promise<void>) {
    const [diagramDoc, sheetDoc] = [new Y.Doc({ meta: { diagramId: "d" } }), new Y.Doc({ meta: { sheetId: "s" } })];
    const channel = newWSChannel({ diagramDoc, sheetDoc, assetAPI: { saveAsset } } as any);
    const promise = initLocalMcpClient(mcp);
    const ws = FakeWebSocket.list[0];
    ws.open();
    await promise;
    ws.receive({ type: "initial", id: "app" });
    ws.sent = [];
    const received: any[] = [];
    const unbind = websocketAssetCallback.bind((data) => received.push(data));
    const dispose = () => {
      unbind();
      channel.close();
    };
    return { ws, received, dispose };
  }
  const response = { type: "asset-res", id: "a.svg", asset: btoa("<svg/>"), fileType: "image/svg+xml" };

  test("should save the received asset once before using it", async () => {
    const saveAsset = vi.fn(async () => {});
    const { ws, received, dispose } = await setup(saveAsset);
    ws.receive(response);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(saveAsset).toHaveBeenCalledTimes(1);
    expect(received[0]).toMatchObject({ id: "a.svg", saveError: undefined });
    dispose();
  });

  test("should tell when the received asset can't be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ws, received, dispose } = await setup(() => Promise.reject(new Error("full")));
    ws.receive(response);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0].saveError.message).toBe("full");
    dispose();
  });

  test("should not request the same asset repeatedly while waiting for it", async () => {
    vi.useFakeTimers();
    const { ws, dispose } = await setup(async () => {});
    requestAssetSync("a.svg");
    requestAssetSync("a.svg");
    requestAssetSync("b.svg");
    expect(ws.sent.map((d) => d.id)).toEqual(["a.svg", "b.svg"]);
    vi.advanceTimersByTime(6000);
    requestAssetSync("a.svg");
    expect(ws.sent.map((d) => d.id)).toEqual(["a.svg", "b.svg", "a.svg"]);
    vi.useRealTimers();
    dispose();

    // Peers in rooms can get the asset at any time.
    const promise = initWSClient(room);
    const roomSocket = FakeWebSocket.list[1];
    roomSocket.open();
    await promise;
    requestAssetSync("a.svg");
    requestAssetSync("a.svg");
    expect(roomSocket.sent).toHaveLength(2);
  });
});
