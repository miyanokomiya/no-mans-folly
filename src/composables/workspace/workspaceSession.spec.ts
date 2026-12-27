import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { stringToUint8Array, uint8ArrayToString } from "../../utils/yjs";
import { newFileInMemoryAccess } from "../fileInMemoryAccess";

// The endpoint is derived from this when the module is loaded.
vi.stubEnv("API_HOST", "http://localhost/");
const { newWorkspaceSession } = await import("./workspaceSession");
const { initWSClient, closeWSClient } = await import("../realtime/websocketChannel");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("indexedDB", { databases: async () => [] });
});
// Sessions respond to messages of the room until they stop.
const stops: (() => void)[] = [];
afterEach(() => {
  closeWSClient();
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup() {
  let count = 0;
  const session = newWorkspaceSession({ generateUuid: () => `id_${++count}` });
  const stop = session.start();
  stops.push(stop);
  const fileAccess = newFileInMemoryAccess();
  await session.initDiagram();
  const readSheetNames = async () => {
    const doc = new Y.Doc();
    await fileAccess.openDiagram(doc);
    return Object.values(doc.getMap("sheet_store").toJSON()).map((s: any) => s.name);
  };
  const rename = (name: string) => {
    const { sheetStore } = session.getState().diagram.stores;
    sheetStore.patchEntity(sheetStore.getSelectedSheet()!.id, { name });
  };
  return { session, stop, fileAccess, rename, readSheetNames };
}

/** Joins the room with a fake connection. */
async function joinRoom(canHost: boolean) {
  const sent: any[] = [];
  const close = vi.fn();
  const ws = Object.assign(new EventTarget(), { send: (data: string) => sent.push(JSON.parse(data)), close });
  vi.stubGlobal(
    "WebSocket",
    vi.fn(function () {
      return ws;
    }),
  );
  const connecting = initWSClient({ canHost, roomId: "room" });
  ws.dispatchEvent(new Event("open"));
  await connecting;

  const receive = (data: object) => ws.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  receive({ type: "initial", id: "me" });
  const getSent = (type: string) => sent.filter((data) => data.type === type);
  const request = async (data: object, responseType: string) => {
    const count = getSent(responseType).length;
    receive({ ...data, sender: "other" });
    // Reading the file doesn't depend on fake timers.
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 50));
    vi.useFakeTimers();
    return getSent(responseType).slice(count);
  };
  /** Returns the number of responses to the request. */
  const requestAsset = async (id: string) => (await request({ type: "asset-req", id }, "asset-res")).length;
  /** Returns the content of each response to the request. */
  const requestSheet = async (id: string) => {
    const update = uint8ArrayToString(Y.encodeStateAsUpdate(new Y.Doc()));
    const responses = await request({ type: "sheet-sync-req", id, update }, "sheet-sync-res");
    return responses.map((data) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, stringToUint8Array(data.update));
      return doc.getMap("test").toJSON();
    });
  };
  return { close, requestAsset, requestSheet, getHostInfo: () => getSent("connection").map((data) => data.canHost) };
}

/** The workspace can't be read until "finish" is called. */
function newOpeningAccess() {
  const fileAccess = newFileInMemoryAccess();
  let finish!: (chosen: boolean) => void;
  const chosen = new Promise<boolean>((resolve) => (finish = resolve));
  vi.spyOn(fileAccess, "openDiagram").mockImplementation(async () => ((await chosen) ? true : undefined));
  return { fileAccess, finish };
}

const image = new Blob(["image"], { type: "image/png" });

describe("newWorkspaceSession", () => {
  test("should tell changes of the state, and dispose docs when they're replaced", async () => {
    const { session } = await setup();
    const { diagram, sheet, ready } = session.getState();
    expect(ready).toBe(true);
    const onDestroy = vi.fn();
    diagram.doc.on("destroy", onDestroy);
    sheet.doc.on("destroy", onDestroy);
    const onChange = vi.fn();
    const unwatch = session.watch(onChange);

    await session.clearDiagram();
    expect(onChange).toHaveBeenCalled();
    expect(session.getState().diagram).not.toBe(diagram);
    expect(session.getState().sheet).not.toBe(sheet);
    expect(onDestroy).toHaveBeenCalledTimes(2);

    onChange.mockClear();
    unwatch();
    await session.clearDiagram();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("should save pending changes when it stops, and save again after it restarts", async () => {
    const { session, stop, fileAccess, rename, readSheetNames } = await setup();
    session.setWorkspace("local", fileAccess);
    rename("a");
    expect(session.getState().savePending.diagram).toBe(true);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(await readSheetNames()).toEqual(["a"]);

    rename("b");
    await vi.advanceTimersByTimeAsync(10000);
    expect(await readSheetNames()).toEqual(["a"]);

    session.start();
    rename("c");
    await vi.advanceTimersByTimeAsync(10000);
    expect(await readSheetNames()).toEqual(["c"]);
    expect(session.getState().savePending.diagram).toBe(false);
  });

  test("should save changes to the previous workspace when another one is set", async () => {
    const { session, fileAccess, rename, readSheetNames } = await setup();
    session.setWorkspace("local", fileAccess);
    rename("a");
    const another = newFileInMemoryAccess();
    const save = vi.spyOn(another, "overwriteDiagramDoc");
    session.setWorkspace("local", another);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await readSheetNames()).toEqual(["a"]);
    expect(save).not.toHaveBeenCalled();
  });

  describe("while a workspace is being opened in the room", () => {
    test("should keep sending files, and not become the host when it's canceled", async () => {
      const { session } = await setup();
      await session.getState().assetAPI.saveAsset("a", image);
      const { requestAsset, getHostInfo, close } = await joinRoom(false);
      const { fileAccess, finish } = newOpeningAccess();

      session.setWorkspace("local", fileAccess);
      expect(await requestAsset("a")).toBe(1);
      const opening = session.openDiagramFromWorkspace();
      expect(await requestAsset("a")).toBe(1);

      finish(false);
      expect(await opening).toBe(false);
      session.setWorkspace("", fileAccess);
      expect(await requestAsset("a")).toBe(1);
      expect(getHostInfo()).not.toContain(true);
      expect(close).not.toHaveBeenCalled();
    });

    test("should keep sending files of the previous workspace until the room is closed", async () => {
      const { session, fileAccess: previous } = await setup();
      session.setWorkspace("local", previous);
      await session.openDiagramFromWorkspace();
      await previous.saveAsset("a", image);
      const sheetDoc = new Y.Doc();
      sheetDoc.getMap("test").set("name", "previous");
      await previous.overwriteSheetDoc("unopened", sheetDoc);
      const { requestAsset, requestSheet, getHostInfo, close } = await joinRoom(true);
      const { fileAccess, finish } = newOpeningAccess();

      session.setWorkspace("google", fileAccess);
      const opening = session.openDiagramFromWorkspace();
      expect(await requestAsset("a")).toBe(1);
      expect(await requestSheet("unopened")).toEqual([{ name: "previous" }]);
      expect(getHostInfo()).toEqual([]);
      expect(close).not.toHaveBeenCalled();

      finish(true);
      expect(await opening).toBe(true);
      expect(close).toHaveBeenCalled();

      // Files of the opened one are sent after joining again.
      await fileAccess.saveAsset("b", image);
      const next = await joinRoom(true);
      expect(await next.requestAsset("a")).toBe(0);
      expect(await next.requestAsset("b")).toBe(1);
    });

    test("should stop being the host when opening another workspace is canceled", async () => {
      const { session, fileAccess: previous } = await setup();
      session.setWorkspace("local", previous);
      await session.openDiagramFromWorkspace();
      const { getHostInfo } = await joinRoom(true);
      const { fileAccess, finish } = newOpeningAccess();

      session.setWorkspace("local", fileAccess);
      const opening = session.openDiagramFromWorkspace();
      finish(false);
      await opening;
      session.setWorkspace("", fileAccess);
      expect(getHostInfo()).toEqual([false]);
    });
  });

  test("should become the host after saving the diagram to the workspace", async () => {
    const { session, fileAccess } = await setup();
    const { getHostInfo, requestAsset } = await joinRoom(false);
    expect(await session.saveToWorkspace("local", fileAccess)).toBe(true);
    expect(getHostInfo()).toEqual([true]);
    await fileAccess.saveAsset("a", image);
    expect(await requestAsset("a")).toBe(1);
  });
});
