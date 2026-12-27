import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createShape, getCommonStruct } from "../../shapes";
import { RectangleShape } from "../../shapes/rectangle";
import { newShapeStore } from "../../stores/shapes";
import { newFileInMemoryAccess } from "../fileInMemoryAccess";
import { getRemoteMcpTarget } from "../realtime/remoteMcpTarget";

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
    if (workspace) session.setWorkspace("local", base.fileAccess);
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

      await session.openSheet(first);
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
});
