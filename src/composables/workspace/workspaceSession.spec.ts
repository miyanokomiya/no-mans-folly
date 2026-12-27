import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createShape, getCommonStruct } from "../../shapes";
import { RectangleShape } from "../../shapes/rectangle";
import { newShapeStore } from "../../stores/shapes";
import { newFileInMemoryAccess } from "../fileInMemoryAccess";
import { LOCAL_MCP_UPDATE_ORIGIN } from "../realtime/localMcp";

// The endpoint is derived from this when the module is loaded.
vi.stubEnv("API_HOST", "http://localhost/");
const { newWorkspaceSession } = await import("./workspaceSession");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("indexedDB", { databases: async () => [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup() {
  let count = 0;
  const session = newWorkspaceSession({ generateUuid: () => `id_${++count}` });
  const stop = session.start();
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
});

describe("history of AI edits", () => {
  function getShape(id: string) {
    return createShape<RectangleShape>(getCommonStruct, "rectangle", { id, findex: id, p: { x: 0, y: 0 } });
  }

  async function setupSheets() {
    const base = await setup();
    const { session, fileAccess } = base;
    session.setWorkspace("local", fileAccess);
    const { sheetStore } = session.getState().diagram.stores;
    const first = sheetStore.getSelectedSheet()!.id;
    sheetStore.addEntity({ ...sheetStore.getSelectedSheet()!, id: "second", name: "second" });

    const getStore = () => session.getState().sheet.stores.shapeStore;
    const getX = (id: string) => getStore().getEntity(id)?.p.x;
    const editByAI = (fn: (store: ReturnType<typeof newShapeStore>) => void) => {
      const { doc } = session.getState().sheet;
      const remote = new Y.Doc();
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
      const vector = Y.encodeStateVector(remote);
      remote.transact(() => fn(newShapeStore({ ydoc: remote })));
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, vector), LOCAL_MCP_UPDATE_ORIGIN);
    };
    const editFile = async (sheetId: string, fn: (store: ReturnType<typeof newShapeStore>) => void) => {
      const doc = new Y.Doc();
      await fileAccess.openSheet(sheetId, doc);
      fn(newShapeStore({ ydoc: doc }));
      await fileAccess.overwriteSheetDoc(sheetId, doc);
    };
    const readX = async (sheetId: string, id: string) => {
      const doc = new Y.Doc();
      await fileAccess.openSheet(sheetId, doc);
      return newShapeStore({ ydoc: doc }).getEntity(id)?.p.x;
    };
    const getAiUndo = () => session.getState().aiUndoManager;

    getStore().addEntity(getShape("a"));
    getStore().addEntity(getShape("b"));
    return { ...base, first, getStore, getX, editByAI, editFile, readX, getAiUndo };
  }

  test("should undo and redo AI edits after the sheet opens again", async () => {
    const { session, first, getX, editByAI, readX, getAiUndo } = await setupSheets();
    editByAI((s) => s.patchEntity("a", { p: { x: 1, y: 0 } }));
    editByAI((s) => s.deleteEntities(["b"]));

    await session.openSheet("second");
    expect(getAiUndo().canUndo()).toBe(false);
    editByAI((s) => s.addEntity(getShape("c")));

    await session.openSheet(first);
    expect([getX("a"), getX("b"), getX("c")]).toEqual([1, undefined, undefined]);
    getAiUndo().undo();
    expect([getX("a"), getX("b")]).toEqual([1, 0]);
    getAiUndo().undo();
    expect(getX("a")).toBe(0);
    expect(getAiUndo().canUndo()).toBe(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect([await readX(first, "a"), await readX(first, "b")]).toEqual([0, 0]);

    // Items to redo should remain as well.
    await session.openSheet("second");
    getAiUndo().undo();
    expect(getX("c")).toBe(undefined);
    await session.openSheet(first);
    expect(getAiUndo().canUndo()).toBe(false);
    getAiUndo().redo();
    expect(getX("a")).toBe(1);
    expect(session.getState().undoManager.canUndo()).toBe(false);
  });

  test("should keep changes that others saved while the sheet wasn't open", async () => {
    const { session, first, getX, editByAI, editFile, getAiUndo } = await setupSheets();
    editByAI((s) => s.patchEntity("a", { p: { x: 1, y: 0 }, rotation: 1 }));
    await session.openSheet("second");
    await editFile(first, (s) => {
      s.patchEntity("a", { p: { x: 5, y: 0 } });
      s.addEntity(getShape("d"));
    });

    await session.openSheet(first);
    expect([getX("a"), getX("d")]).toEqual([5, 0]);
    getAiUndo().undo();
    expect([getX("a"), getX("d")]).toEqual([5, 0]);
  });

  test("should discard the history when the content of the sheet was replaced", async () => {
    const { session, fileAccess, first, getStore, editByAI, getAiUndo } = await setupSheets();
    editByAI((s) => s.patchEntity("a", { p: { x: 1, y: 0 } }));
    await session.openSheet("second");
    const doc = new Y.Doc();
    newShapeStore({ ydoc: doc }).addEntity(getShape("z"));
    await fileAccess.overwriteSheetDoc(first, doc);

    await session.openSheet(first);
    expect(
      getStore()
        .getEntities()
        .map((s) => s.id),
    ).toEqual(["z"]);
    expect(getAiUndo().canUndo()).toBe(false);
  });

  test("should keep the history when the sheet fails to be saved or loaded once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { session, fileAccess, first, getX, editByAI, getAiUndo } = await setupSheets();
    editByAI((s) => s.patchEntity("a", { p: { x: 1, y: 0 } }));
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValue(new Error("save"));
    await session.openSheet("second");

    const load = vi.spyOn(fileAccess, "openSheet").mockRejectedValue(new Error("load"));
    await session.openSheet(first);
    expect(session.getState().sheet.loadFailed).toBe(true);
    expect(getAiUndo().canUndo()).toBe(false);

    load.mockRestore();
    await session.retryOpenSheet();
    expect(getX("a")).toBe(1);
    getAiUndo().undo();
    expect(getX("a")).toBe(0);
    save.mockRestore();
  });

  test("should use the kept doc even if the sheet is requested again while opening", async () => {
    const { session, first, getX, editByAI, getAiUndo } = await setupSheets();
    editByAI((s) => s.patchEntity("a", { p: { x: 1, y: 0 } }));
    await session.openSheet("second");
    await Promise.all([session.openSheet(first), session.openSheet("second"), session.openSheet(first)]);
    getAiUndo().undo();
    expect(getX("a")).toBe(0);
  });

  test("should discard histories when another diagram opens", async () => {
    const { session, editByAI } = await setupSheets();
    editByAI((s) => s.patchEntity("a", { p: { x: 1, y: 0 } }));
    const { doc } = session.getState().sheet;
    const onDestroy = vi.fn();
    doc.on("destroy", onDestroy);
    await session.openSheet("second");
    expect(onDestroy).not.toHaveBeenCalled();
    await session.clearDiagram();
    expect(onDestroy).toHaveBeenCalledTimes(1);
  });
});
