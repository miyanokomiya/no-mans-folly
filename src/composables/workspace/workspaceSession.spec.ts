import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createShape, getCommonStruct } from "../../shapes";
import { RectangleShape } from "../../shapes/rectangle";
import { newShapeStore } from "../../stores/shapes";
import { newFileInMemoryAccess } from "../fileInMemoryAccess";
import { stringToUint8Array, uint8ArrayToString } from "../../utils/yjs";
import { getRemoteMcpTarget } from "../realtime/remoteMcpTarget";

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

describe("deleteSheetFile", () => {
  /** "second" is open, and has a change that isn't saved. */
  async function setupSheets() {
    const base = await setup();
    const { session, fileAccess } = base;
    await session.saveToWorkspace("local", fileAccess);
    const { sheetStore } = session.getState().diagram.stores;
    const selected = sheetStore.getSelectedSheet()!;
    sheetStore.addEntity({ ...selected, id: "second", name: "second" });
    await session.openSheet("second");
    await session.flush();
    const edit = () =>
      session
        .getState()
        .sheet.stores.shapeStore.addEntity(createShape(getCommonStruct, "rectangle", { id: "a", findex: "a" }));
    edit();
    const hasContent = async () => {
      const doc = new Y.Doc();
      await fileAccess.openSheet("second", doc);
      return newShapeStore({ ydoc: doc }).getEntities().length > 0;
    };
    const deleteFile = vi.spyOn(fileAccess, "deleteSheetFile");
    return { ...base, first: selected.id, sheetStore, hasContent, deleteFile, edit };
  }

  test("should delete the file after another sheet opens and the diagram is saved", async () => {
    const { session, first, sheetStore, hasContent, deleteFile, readSheetNames } = await setupSheets();
    sheetStore.deleteEntities(["second"]);
    const deleting = session.deleteSheetFile("second");
    await vi.advanceTimersByTimeAsync(0);
    expect(deleteFile, "the sheet is still open").not.toHaveBeenCalled();
    expect(session.getState().deletingFileCount).toBe(1);

    await session.openSheet(first);
    await deleting;
    expect(deleteFile).toHaveBeenCalledWith("second");
    expect(session.getState().deletingFileCount).toBe(0);
    expect(await readSheetNames()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60000);
    expect(await hasContent()).toBe(false);
  });

  test("should keep the file when the diagram can't be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { session, first, sheetStore, hasContent, deleteFile, fileAccess } = await setupSheets();
    vi.spyOn(fileAccess, "overwriteDiagramDoc").mockRejectedValue(new Error("unavailable"));
    sheetStore.deleteEntities(["second"]);
    const deleting = session.deleteSheetFile("second");
    await Promise.all([expect(deleting).rejects.toThrow("hasn't been saved"), session.openSheet(first)]);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(await hasContent()).toBe(true);
  });

  test("should keep the file when the diagram file is missing", async () => {
    const { session, first, sheetStore, deleteFile, fileAccess } = await setupSheets();
    sheetStore.deleteEntities(["second"]);
    await session.openSheet(first);
    vi.spyOn(fileAccess, "openDoc").mockResolvedValue(true);
    await expect(session.deleteSheetFile("second")).rejects.toThrow("hasn't been saved");
    expect(deleteFile).not.toHaveBeenCalled();
  });

  test("should discard changes that couldn't be saved, rather than create the file again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { session, first, sheetStore, hasContent, fileAccess } = await setupSheets();
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValue(new Error("unavailable"));
    sheetStore.deleteEntities(["second"]);
    const deleting = session.deleteSheetFile("second");
    await session.openSheet(first);
    await deleting;
    save.mockRestore();
    await vi.advanceTimersByTimeAsync(120000);
    expect(await hasContent()).toBe(false);
    expect(session.getState().mergePending).toBe(false);
  });

  test("should refuse to delete the file of the sheet in the diagram", async () => {
    const { session, deleteFile } = await setupSheets();
    await expect(session.deleteSheetFile("second")).rejects.toThrow("hasn't been deleted");
    expect(deleteFile).not.toHaveBeenCalled();
  });
});

describe("updateUnopenedSheet", () => {
  type EditShapes = (store: ReturnType<typeof newShapeStore>) => void;
  const getShape = (id: string) =>
    createShape<RectangleShape>(getCommonStruct, "rectangle", { id, findex: id, p: { x: 0, y: 0 } });
  const moveA =
    (x: number): EditShapes =>
    (s) =>
      s.patchEntity("a", { p: { x, y: 0 } });

  /** "first" has shapes and "second" is open. */
  async function setupSheets(workspace = true) {
    const base = await setup();
    const { session } = base;
    if (workspace) await session.saveToWorkspace("local", base.fileAccess);
    const { sheetStore } = session.getState().diagram.stores;
    const selected = sheetStore.getSelectedSheet()!;
    const first = selected.id;
    sheetStore.addEntity({ ...selected, id: "second", name: "second" });
    session.getState().sheet.stores.shapeStore.addEntities([getShape("a"), getShape("b")]);
    await session.openSheet("second");

    const getX = (id: string) => session.getState().sheet.stores.shapeStore.getEntity(id)?.p.x;
    const load = () => getRemoteMcpTarget()!.loadSheet(first);
    const readX = async (id: string) => newShapeStore({ ydoc: await load() }).getEntity(id)?.p.x;
    const createUpdate = async (fn: EditShapes) => {
      const doc = await load();
      const vector = Y.encodeStateVector(doc);
      doc.transact(() => fn(newShapeStore({ ydoc: doc })));
      return Y.encodeStateAsUpdate(doc, vector);
    };
    const send = (update: Uint8Array) => getRemoteMcpTarget()!.updateUnopenedSheet(first, update);
    const edit = async (fn: EditShapes) => send(await createUpdate(fn));
    const getAiUndo = () => session.getState().aiUndoManager;
    return { ...base, first, getX, readX, createUpdate, send, edit, getAiUndo };
  }

  test.each([true, false])(
    "should save edits, and undo them after the sheet opens: workspace %s",
    async (workspace) => {
      const { session, first, getX, readX, edit, getAiUndo } = await setupSheets(workspace);
      expect(await edit(moveA(1))).toEqual({ saved: true });
      expect(await edit((s) => s.deleteEntities(["b"]))).toEqual({ saved: true });
      expect([await readX("a"), await readX("b")]).toEqual([1, undefined]);
      expect(getAiUndo().canUndo()).toBe(false);
      expect(session.getState().mergePending).toBe(false);
      expect(session.getState().aiChangedSheetIds).toEqual(new Set([first]));

      await session.openSheet(first);
      expect(session.getState().aiChangedSheetIds).toEqual(new Set());
      expect([getX("a"), getX("b")]).toEqual([1, undefined]);
      getAiUndo().undo();
      expect([getX("a"), getX("b")]).toEqual([1, 0]);
      getAiUndo().undo();
      expect([getX("a"), getX("b")]).toEqual([0, 0]);
      expect(session.getState().undoManager.canUndo()).toBe(false);

      // The history ends in the same way as the one of the user.
      await session.openSheet("second");
      await session.openSheet(first);
      expect(getX("a")).toBe(0);
      expect(getAiUndo().canUndo()).toBe(false);
      expect(getAiUndo().canRedo()).toBe(false);
    },
  );

  test("should refuse edits when the user opens the sheet in the meantime", async () => {
    const { session, first, getX, createUpdate, send, getAiUndo } = await setupSheets();
    const update = await createUpdate(moveA(1));
    const opening = session.openSheet(first);
    await expect(send(update)).rejects.toThrow("nothing was changed");
    await opening;
    await expect(send(update)).rejects.toThrow("The user opened this sheet");
    expect(getX("a")).toBe(0);
    expect(getAiUndo().canUndo()).toBe(false);
  });

  test("should keep edits when the sheet opens while they're being saved", async () => {
    const { session, fileAccess, first, getX, edit, getAiUndo } = await setupSheets();
    const save = fileAccess.overwriteSheetDoc;
    const onSave = vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return save(...args);
    });
    const editing = edit(moveA(1));
    await vi.advanceTimersByTimeAsync(100);
    expect(onSave).toHaveBeenCalledTimes(1);
    const opening = session.openSheet(first);
    await vi.advanceTimersByTimeAsync(5000);
    await opening;
    expect(await editing).toEqual({ saved: true });
    expect(getX("a")).toBe(1);
    getAiUndo().undo();
    expect(getX("a")).toBe(0);
  });

  test("should refuse edits when the sheet has been replaced", async () => {
    const { session, fileAccess, first, getX, createUpdate, send, edit, getAiUndo } = await setupSheets();
    await edit(moveA(1));
    const update = await createUpdate(moveA(2));
    const replaced = new Y.Doc();
    newShapeStore({ ydoc: replaced }).addEntity(getShape("z"));
    await fileAccess.overwriteSheetDoc(first, replaced);

    await expect(send(update)).rejects.toThrow("The sheet was replaced");
    await session.openSheet(first);
    expect([getX("a"), getX("z")]).toEqual([undefined, 0]);
    expect(getAiUndo().canUndo()).toBe(false);
  });

  test("should keep edits that couldn't be saved, and save them later", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { session, fileAccess, first, getX, readX, edit, getAiUndo } = await setupSheets();
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValue(new Error("offline"));
    expect(await edit(moveA(1))).toEqual({ saved: false });
    expect(await edit((s) => s.patchEntity("a", { rotation: 1 }))).toEqual({ saved: false });
    expect(session.getState().mergePending).toBe(true);
    expect(await readX("a")).toBe(1);

    save.mockRestore();
    await vi.advanceTimersByTimeAsync(30000);
    expect(session.getState().mergePending).toBe(false);
    await session.openSheet(first);
    getAiUndo().undo();
    getAiUndo().undo();
    expect(getX("a")).toBe(0);
  });

  test("should not wait for slow storages forever", async () => {
    const { fileAccess, edit } = await setupSheets();
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockReturnValue(new Promise(() => {}));
    const editing = edit(moveA(1));
    await vi.advanceTimersByTimeAsync(10000);
    expect(await editing).toEqual({ saved: false });
  });

  test("should change nothing when the sheet can't be loaded or is missing", async () => {
    const { fileAccess, createUpdate, send } = await setupSheets();
    const update = await createUpdate(moveA(1));
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc");
    vi.spyOn(fileAccess, "openSheet").mockRejectedValueOnce(new Error("load"));
    await expect(send(update)).rejects.toThrow("load");
    await expect(getRemoteMcpTarget()!.updateUnopenedSheet("unknown", update)).rejects.toThrow("Sheet not found");
    expect(save).not.toHaveBeenCalled();
  });

  test("should give up sheets that can't be loaded in time", async () => {
    const { fileAccess, createUpdate, send, readX } = await setupSheets();
    const update = await createUpdate(moveA(1));
    vi.spyOn(fileAccess, "openSheet").mockReturnValueOnce(new Promise(() => {}));
    const result = expect(send(update)).rejects.toThrow("in time");
    await vi.advanceTimersByTimeAsync(10000);
    await result;
    expect(await readX("a")).toBe(0);
    expect(await send(update)).toEqual({ saved: true });
  });

  test("should let the user open other sheets while edits are being saved", async () => {
    const { session, fileAccess, edit } = await setupSheets();
    const { sheetStore } = session.getState().diagram.stores;
    sheetStore.addEntity({ ...sheetStore.getEntity("second")!, id: "third" });
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockReturnValueOnce(new Promise(() => {}));
    void edit(moveA(1));
    await vi.advanceTimersByTimeAsync(100);
    await session.openSheet("third");
    expect(session.getState().sheet.doc.meta.sheetId).toBe("third");
  });

  test("should refuse edits, and read the previous workspace while another one is being opened", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { session, fileAccess: previous, readX, createUpdate, send, edit } = await setupSheets();
    // This hasn't been saved to the previous one yet.
    vi.spyOn(previous, "overwriteSheetDoc").mockRejectedValue(new Error("offline"));
    expect(await edit(moveA(1))).toEqual({ saved: false });
    const update = await createUpdate(moveA(2));

    const { fileAccess, finish } = newOpeningAccess();
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc");
    session.setWorkspace("google", fileAccess);
    expect(await readX("a")).toBe(1);
    await expect(send(update)).rejects.toThrow("still loading");
    const opening = session.openDiagramFromWorkspace();
    await expect(send(update)).rejects.toThrow("still loading");
    expect(save).not.toHaveBeenCalled();
    finish(false);
    await opening;
  });

  test("should discard histories when another diagram opens", async () => {
    const { session, first, edit } = await setupSheets();
    await edit(moveA(1));
    const onDestroy = vi.spyOn(Y.Doc.prototype, "destroy");
    await session.clearDiagram();
    expect(onDestroy.mock.contexts.filter((doc) => (doc as Y.Doc).meta?.sheetId === first)).toHaveLength(1);
  });
});

test.each([false, true])(
  "should keep changes that another tab saved when the sheet is cleaned up: switching %s",
  async (switching) => {
    const { session, fileAccess } = await setup();
    session.setWorkspace("local", fileAccess);
    const { sheet } = session.getState();
    const sheetId = sheet.doc.meta.sheetId;
    const getShape = (id: string) =>
      createShape<RectangleShape>(getCommonStruct, "rectangle", { id, findex: id, p: { x: 0, y: 0 } });
    sheet.stores.shapeStore.addEntity(getShape("a"));
    await session.flush();

    const lock = vi.fn((_: string, fn: () => Promise<unknown>) => fn());
    vi.stubGlobal("navigator", { locks: { request: lock } });
    const doc = new Y.Doc();
    await fileAccess.openSheet(sheetId, doc);
    newShapeStore({ ydoc: doc }).addEntity(getShape("b"));
    await fileAccess.overwriteSheetDoc(sheetId, doc);

    const getIds = (store: ReturnType<typeof newShapeStore>) => store.getEntities().map((s) => s.id);
    const open = fileAccess.openSheet.bind(fileAccess);
    vi.spyOn(fileAccess, "openSheet").mockImplementation(async (...args) => {
      if (args[0] === sheetId) await new Promise((resolve) => setTimeout(resolve, 100));
      return open(...args);
    });
    const cleaning = session.cleanCurrentSheet();
    const opening = switching ? session.openSheet("another") : undefined;
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([cleaning, opening]);
    vi.mocked(fileAccess.openSheet).mockRestore();
    expect(session.getState().sheet).not.toBe(sheet);
    if (!switching) expect(getIds(session.getState().sheet.stores.shapeStore)).toEqual(["a", "b"]);
    const saved = new Y.Doc();
    await fileAccess.openSheet(sheetId, saved);
    expect(getIds(newShapeStore({ ydoc: saved }))).toEqual(["a", "b"]);
    expect(lock).toHaveBeenCalledWith(`merge-sheet-${sheetId}`, expect.any(Function));
  },
);

describe("sheets that aren't open in a room", () => {
  const getShape = (id: string) =>
    createShape<RectangleShape>(getCommonStruct, "rectangle", { id, findex: id, p: { x: 0, y: 0 } });
  const getIds = (doc: Y.Doc) =>
    newShapeStore({ ydoc: doc })
      .getEntities()
      .map((s) => s.id);
  const createEdit = (src: Y.Doc, id: string) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(src));
    const vector = Y.encodeStateVector(doc);
    newShapeStore({ ydoc: doc }).addEntity(getShape(id));
    return Y.encodeStateAsUpdate(doc, vector);
  };

  class FakeWebSocket extends EventTarget {
    sent: any[] = [];
    send(data: string) {
      this.sent.push(JSON.parse(data));
    }
    close() {}
    receive(data: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
    }
    getSent = (type: string) => this.sent.filter((d) => d.type === type && d.id === "other");
  }

  async function joinRoom(workspace = false, match = true) {
    const ws = new FakeWebSocket();
    vi.stubGlobal(
      "WebSocket",
      vi.fn(function () {
        return ws;
      }),
    );
    const joining = initWSClient({ canHost: workspace, roomId: "room" });
    ws.dispatchEvent(new Event("open"));
    await joining;
    ws.receive({ type: "initial", id: "me" });
    ws.receive({ type: "room", count: 3 });
    const { diagramDoc } = getRemoteMcpTarget()!;
    const matchDiagram = (id = diagramDoc.meta.diagramId) =>
      ws.receive({ type: "diagram-sync-res", id, update: uint8ArrayToString(Y.encodeStateAsUpdate(diagramDoc)) });
    if (match) matchDiagram();
    const respond = (doc: Y.Doc) =>
      ws.receive({ type: "sheet-sync-res", id: "other", update: uint8ArrayToString(Y.encodeStateAsUpdate(doc)) });
    // Members merge what they were sent into their content, then return it.
    const respondTo = (request: { update: string }, content = new Y.Doc()) => {
      Y.applyUpdate(content, stringToUint8Array(request.update));
      respond(content);
    };
    return { ws, respond, respondTo, matchDiagram };
  }

  async function setupSheet(workspace = false) {
    const base = await setup();
    const { session, fileAccess } = base;
    if (workspace) await session.saveToWorkspace("local", fileAccess);
    const { sheetStore } = session.getState().diagram.stores;
    sheetStore.addEntity({ ...sheetStore.getSelectedSheet()!, id: "other" });
    return { ...base, target: getRemoteMcpTarget()! };
  }

  async function setupRoom(workspace = false) {
    return { ...(await setupSheet(workspace)), ...(await joinRoom(workspace)) };
  }

  test("should get the content from others, then send edits to them", async () => {
    const { ws, target, respond } = await setupRoom();
    const loading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.getSent("sheet-sync-req")).toHaveLength(1);
    // The one not having the sheet responds first.
    respond(new Y.Doc());
    const host = new Y.Doc();
    newShapeStore({ ydoc: host }).addEntity(getShape("a"));
    respond(host);
    const doc = await loading;
    expect(getIds(doc)).toEqual(["a"]);

    expect(await target.updateUnopenedSheet("other", createEdit(doc, "b"))).toEqual({ saved: true });
    const [sent, ...rest] = ws.getSent("sheet-update");
    expect(rest).toEqual([]);
    Y.applyUpdate(host, stringToUint8Array(sent.update));
    expect(getIds(host)).toEqual(["a", "b"]);

    // No need to ask again.
    expect(getIds(await target.loadSheet("other"))).toEqual(["a", "b"]);
    expect(ws.getSent("sheet-sync-req")).toHaveLength(1);
  });

  test("should refuse edits when nobody has the content", async () => {
    const { ws, target, respond } = await setupRoom();
    const loading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    respond(new Y.Doc());
    await vi.advanceTimersByTimeAsync(5000);
    const doc = await loading;
    expect(getIds(doc)).toEqual([]);
    await expect(target.updateUnopenedSheet("other", createEdit(doc, "b"))).rejects.toThrow("nothing was changed");
    expect(ws.getSent("sheet-update")).toEqual([]);
  });

  test("should accept edits on the blank sheet created in this tab", async () => {
    const { ws, target, respond } = await setupRoom();
    target.markSheetAsNew("other");
    const loading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    respond(new Y.Doc());
    respond(new Y.Doc());
    const doc = await loading;
    expect(await target.updateUnopenedSheet("other", createEdit(doc, "a"))).toEqual({ saved: true });
    expect(ws.getSent("sheet-update")).toHaveLength(1);
    expect(getIds(await target.loadSheet("other"))).toEqual(["a"]);
    // No need to ask again even though it was blank.
    expect(ws.getSent("sheet-sync-req")).toHaveLength(1);
  });

  test("should stop waiting when others leave the room", async () => {
    const { ws, target } = await setupRoom();
    const loading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    ws.receive({ type: "room", count: 1 });
    const doc = await loading;
    expect(await target.updateUnopenedSheet("other", createEdit(doc, "b"))).toEqual({ saved: true });
  });

  test("should get changes that others made while this browser was out of the room", async () => {
    const { target, respond } = await setupRoom();
    const host = new Y.Doc();
    newShapeStore({ ydoc: host }).addEntity(getShape("a"));
    const loading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    respond(host);
    // Another member doesn't respond.
    await vi.advanceTimersByTimeAsync(500);
    expect(getIds(await loading)).toEqual(["a"]);

    closeWSClient();
    newShapeStore({ ydoc: host }).addEntity(getShape("b"));
    const room = await joinRoom();
    const reloading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    // This should wait for the same response.
    const another = target.loadSheet("other");
    const requests = room.ws.getSent("sheet-sync-req");
    // The one not having the latest content returns what it was sent.
    room.respondTo(requests[0]);
    await vi.advanceTimersByTimeAsync(1);
    room.respondTo(requests[0], host);
    expect(getIds(await reloading)).toEqual(["a", "b"]);
    expect(getIds(await another)).toEqual(["a", "b"]);
    expect(room.ws.getSent("sheet-sync-req")).toHaveLength(1);
  });

  test("should get changes that others made while opening a workspace was canceled", async () => {
    const { session, ws, respond } = await setupRoom();
    const load = () => getRemoteMcpTarget()!.loadSheet("other");
    const host = new Y.Doc();
    newShapeStore({ ydoc: host }).addEntity(getShape("a"));
    const loading = load();
    await vi.advanceTimersByTimeAsync(1);
    respond(host);
    await vi.advanceTimersByTimeAsync(500);
    await loading;

    const { fileAccess, finish } = newOpeningAccess();
    session.setWorkspace("local", fileAccess);
    const opening = session.openDiagramFromWorkspace();
    await vi.advanceTimersByTimeAsync(1);
    const update = createEdit(host, "b");
    Y.applyUpdate(host, update);
    ws.receive({ type: "sheet-update", id: "other", update: uint8ArrayToString(update), sender: "x" });
    finish(false);
    await opening;
    session.setWorkspace("", fileAccess);

    const reloading = load();
    await vi.advanceTimersByTimeAsync(1);
    respond(host);
    await vi.advanceTimersByTimeAsync(500);
    const doc = await reloading;
    expect(getIds(doc)).toEqual(["a", "b"]);
    const { updateUnopenedSheet } = getRemoteMcpTarget()!;
    expect(await updateUnopenedSheet("other", createEdit(doc, "c"))).toEqual({ saved: true });
  });

  describe("while a workspace is being opened", () => {
    async function openWorkspace(workspace: boolean) {
      const room = await setupRoom(workspace);
      const { session, ws } = room;
      const host = new Y.Doc();
      const opening = newOpeningAccess();
      const receive = (id: string) => {
        const update = createEdit(host, id);
        Y.applyUpdate(host, update);
        ws.receive({ type: "sheet-update", id: "other", update: uint8ArrayToString(update), sender: "x" });
      };
      session.setWorkspace("google", opening.fileAccess);
      // This arrives before the diagram starts being loaded.
      receive("a");
      const result = session.openDiagramFromWorkspace();
      await vi.advanceTimersByTimeAsync(1);
      receive("b");
      return { ...room, ...opening, previous: room.fileAccess, result, receive };
    }

    test("should keep changes made by others when it's canceled", async () => {
      const { session, fileAccess, finish, result, receive } = await openWorkspace(false);
      finish(false);
      expect(await result).toBe(false);
      receive("c");
      session.setWorkspace("", fileAccess);
      // Nobody can send them again.
      closeWSClient();
      await session.openSheet("other");
      expect(getIds(session.getState().sheet.doc)).toEqual(["a", "b", "c"]);
    });

    test("should not save the current diagram to the workspace that couldn't be opened", async () => {
      const { session, fileAccess, finish, result, rename } = await openWorkspace(false);
      const save = vi.spyOn(fileAccess, "overwriteDiagramDoc");
      // Saving changes made by others takes a while.
      const request = async (_name: string, fn: () => Promise<unknown>) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return fn();
      };
      vi.stubGlobal("navigator", { locks: { request } });
      finish(false);
      await vi.advanceTimersByTimeAsync(10);
      rename("changed");
      await vi.advanceTimersByTimeAsync(50);
      expect(await result).toBe(false);
      session.setWorkspace("", fileAccess);
      await vi.advanceTimersByTimeAsync(10000);
      expect(save).not.toHaveBeenCalled();
    });

    test("should not save changes made by others to the opened workspace", async () => {
      const { fileAccess, finish, result } = await openWorkspace(false);
      finish(true);
      expect(await result).toBe(true);
      await vi.advanceTimersByTimeAsync(10000);
      const doc = new Y.Doc();
      await fileAccess.openSheet("other", doc);
      expect(getIds(doc)).toEqual([]);
    });

    test("should save changes made by others to the previous workspace, not to the opened one", async () => {
      const { previous, fileAccess, finish, result } = await openWorkspace(true);
      finish(true);
      expect(await result).toBe(true);
      await vi.advanceTimersByTimeAsync(10000);
      const [previousDoc, nextDoc] = [new Y.Doc(), new Y.Doc()];
      await previous.openSheet("other", previousDoc);
      await fileAccess.openSheet("other", nextDoc);
      expect(getIds(previousDoc)).toEqual(["a", "b"]);
      expect(getIds(nextDoc)).toEqual([]);
    });
  });

  test("should send edits made out of the room when joining it", async () => {
    const { target, session } = await setupSheet(true);
    const doc = await target.loadSheet("other");
    expect(await target.updateUnopenedSheet("other", createEdit(doc, "a"))).toEqual({ saved: true });

    // The user can open and leave the sheet before joining.
    const openSheetId = session.getState().sheet.doc.meta.sheetId;
    await Promise.all([session.openSheet("other"), vi.advanceTimersByTimeAsync(1000)]);
    await Promise.all([session.openSheet(openSheetId), vi.advanceTimersByTimeAsync(1000)]);

    const { ws, matchDiagram } = await joinRoom(true, false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.getSent("sheet-sync-req")).toEqual([]);
    matchDiagram();
    await vi.advanceTimersByTimeAsync(1);
    const requests = ws.getSent("sheet-sync-req");
    expect(requests).toHaveLength(1);
    const host = new Y.Doc();
    Y.applyUpdate(host, stringToUint8Array(requests[0].update));
    expect(getIds(host)).toEqual(["a"]);
  });

  test("should send edits being saved when joining the room", async () => {
    const { target, fileAccess } = await setupSheet(true);
    const doc = await target.loadSheet("other");
    const save = fileAccess.overwriteSheetDoc;
    let ws: FakeWebSocket;
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementationOnce(async (...args) => {
      ws = (await joinRoom(true)).ws;
      return save(...args);
    });
    expect(await target.updateUnopenedSheet("other", createEdit(doc, "a"))).toEqual({ saved: true });
    expect(ws!.getSent("sheet-update")).toHaveLength(1);
  });

  test("should send nothing to the room showing another diagram", async () => {
    const { target } = await setupSheet(true);
    const doc = await target.loadSheet("other");
    await target.updateUnopenedSheet("other", createEdit(doc, "a"));
    const { ws, matchDiagram } = await joinRoom(true, false);
    matchDiagram("another");
    const latest = await target.loadSheet("other");
    await target.updateUnopenedSheet("other", createEdit(latest, "b"));
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.sent.filter((d) => d.id === "other")).toEqual([]);
  });

  test("should trust the workspace, and send nothing after leaving the room", async () => {
    const { ws, target, fileAccess, respond } = await setupRoom(true);
    const loading = target.loadSheet("other");
    await vi.advanceTimersByTimeAsync(1);
    // Nobody has the content.
    respond(new Y.Doc());
    respond(new Y.Doc());
    const doc = await loading;
    const save = fileAccess.overwriteSheetDoc;
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementationOnce(async (...args) => {
      closeWSClient();
      return save(...args);
    });
    expect(await target.updateUnopenedSheet("other", createEdit(doc, "b"))).toEqual({ saved: true });
    expect(ws.getSent("sheet-update")).toEqual([]);
  });
});
