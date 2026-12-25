import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newFileInMemoryAccess } from "../composables/fileInMemoryAccess";
import { newSheetStore } from "../stores/sheets";
import { newShapeStore } from "../stores/shapes";
import { createShape, getCommonStruct } from "../shapes";
import { Shape } from "../models";

// The endpoint is derived from this when the module is loaded.
vi.stubEnv("API_HOST", "http://localhost/");
const { usePersistence } = await import("./persistence");
const { getRemoteMcpTarget } = await import("../composables/realtime/remoteMcpTarget");
const { WS_UPDATE_ORIGIN } = await import("../composables/realtime/websocketChannel");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("indexedDB", { databases: async () => [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function newShape(id: string): Shape {
  return createShape(getCommonStruct, "rectangle", { id, findex: id });
}

/** Prepares a workspace having 2 sheets. Each of them has a shape. */
async function setup() {
  const fileAccess = newFileInMemoryAccess();
  const diagramDoc = new Y.Doc();
  newSheetStore({ ydoc: diagramDoc }).addEntities(["a", "b"].map((id) => ({ id, findex: id, name: id })));
  await fileAccess.overwriteDiagramDoc(diagramDoc);
  for (const id of ["a", "b"]) {
    const doc = new Y.Doc();
    newShapeStore({ ydoc: doc }).addEntity(newShape(`${id}_original`));
    await fileAccess.overwriteSheetDoc(id, doc);
  }

  let broken: string | undefined;
  const openSheet = fileAccess.openSheet.bind(fileAccess);
  vi.spyOn(fileAccess, "openSheet").mockImplementation(async (id, doc) => {
    if (id === broken) throw new Error("unreadable");
    return openSheet(id, doc);
  });
  const readIds = async (id: string) => {
    const doc = new Y.Doc();
    await openSheet(id, doc);
    return newShapeStore({ ydoc: doc })
      .getEntities()
      .map((s) => s.id);
  };

  const { result } = renderHook(() => usePersistence({ generateUuid: () => "new", fileAccess }));
  await act(async () => result.current.setWorkspaceType("local"));
  const open = (id: string) => act(async () => result.current.openSheet(id));
  return {
    result,
    fileAccess,
    readIds,
    open,
    openWorkspace: () => act(async () => void (await result.current.openDiagramFromWorkspace())),
    setBroken: (id?: string) => (broken = id),
    wait: () => act(async () => void (await vi.advanceTimersByTimeAsync(30000))),
    getIds: () => result.current.shapeStore.getEntities().map((s) => s.id),
  };
}

describe("usePersistence", () => {
  test("should save changes of a sheet whose file was loaded or doesn't exist yet", async () => {
    const { result, readIds, open, openWorkspace, wait } = await setup();
    await openWorkspace();
    act(() => result.current.shapeStore.addEntity(newShape("x")));
    await wait();
    expect(await readIds("a")).toEqual(["a_original", "x"]);

    await open("c");
    expect(result.current.sheetLoadFailed).toBe(false);
    act(() => result.current.shapeStore.addEntity(newShape("y")));
    await wait();
    expect(await readIds("c")).toEqual(["y"]);
  });

  test("should not overwrite the file that couldn't be loaded, and should be able to load it again", async () => {
    const { result, fileAccess, readIds, open, openWorkspace, setBroken, wait, getIds } = await setup();
    await openWorkspace();
    setBroken("b");
    await open("b");
    expect(result.current.sheetLoadFailed).toBe(true);
    expect(getIds()).toEqual([]);

    const save = vi.spyOn(fileAccess, "overwriteSheetDoc");
    act(() => result.current.shapeStore.addEntity(newShape("x")));
    await wait();
    await act(async () => result.current.cleanCurrentSheet());
    await act(async () => result.current.flushSaveThrottles());
    expect(save).not.toHaveBeenCalled();
    expect(await readIds("b")).toEqual(["b_original"]);

    await act(async () => result.current.retryOpenSheet());
    expect(result.current.sheetLoadFailed).toBe(true);

    setBroken();
    await act(async () => result.current.retryOpenSheet());
    expect(result.current.sheetLoadFailed).toBe(false);
    // Changes that reached the sheet in the meantime are merged.
    expect(getIds()).toEqual(["b_original", "x"]);
    // They're saved in the same way as the user's changes, but aren't targets of undo.
    expect(result.current.savePending.sheet).toBe(true);
    expect(result.current.undoManager.canUndo()).toBe(false);
    await wait();
    expect(await readIds("b")).toEqual(["b_original", "x"]);

    act(() => result.current.shapeStore.addEntity(newShape("y")));
    await wait();
    expect(await readIds("b")).toEqual(["b_original", "x", "y"]);
  });

  test("should merge received updates into the file after it gets available, even when another sheet is open", async () => {
    const { result, readIds, open, openWorkspace, setBroken, wait } = await setup();
    await openWorkspace();
    setBroken("b");
    await open("b");
    const remote = new Y.Doc();
    newShapeStore({ ydoc: remote }).addEntity(newShape("remote"));
    act(() =>
      Y.applyUpdate(result.current.shapeStore.getScope().doc!, Y.encodeStateAsUpdate(remote), WS_UPDATE_ORIGIN),
    );
    await open("a");
    expect(result.current.sheetLoadFailed).toBe(false);
    expect(await readIds("b")).toEqual(["b_original"]);

    setBroken();
    await wait();
    expect(await readIds("b")).toEqual(["b_original", "remote"]);
    expect(await readIds("a")).toEqual(["a_original"]);
  });

  test("should not lose changes when sheets are switched while saving merged one", async () => {
    const { result, fileAccess, readIds, open, openWorkspace, setBroken, wait } = await setup();
    await openWorkspace();
    setBroken("b");
    await open("b");
    act(() => result.current.shapeStore.addEntity(newShape("remote")));
    setBroken();
    await act(async () => result.current.retryOpenSheet());

    const save = fileAccess.overwriteSheetDoc;
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementation(async (id, doc) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return save(id, doc);
    });
    act(() => result.current.shapeStore.addEntity(newShape("x")));
    await act(async () => void (await vi.advanceTimersByTimeAsync(5100)));
    await act(async () => {
      const opening = result.current.openSheet("a");
      await vi.advanceTimersByTimeAsync(5000);
      await opening;
    });
    await wait();
    expect(await readIds("b")).toEqual(["b_original", "remote", "x"]);
  });

  test("should keep merged updates until they're saved", async () => {
    const { result, fileAccess, readIds, open, openWorkspace, setBroken, wait } = await setup();
    await openWorkspace();
    setBroken("b");
    await open("b");
    act(() => result.current.shapeStore.addEntity(newShape("remote")));
    setBroken();
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValueOnce(new Error("full"));
    await act(async () => result.current.retryOpenSheet());
    await wait();
    expect(await readIds("b")).toEqual(["b_original"]);
    expect(result.current.mergePending).toBe(true);

    await open("a");
    await wait();
    expect(await readIds("b")).toEqual(["b_original", "remote"]);
    expect(result.current.mergePending).toBe(false);
  });

  test("should let AI clients read changes that aren't in the file yet, but not edit the sheet being cleaned", async () => {
    const { result, fileAccess, open, openWorkspace, setBroken } = await setup();
    await openWorkspace();
    setBroken("b");
    await open("b");
    expect(getRemoteMcpTarget()).toMatchObject({ ready: true, loadFailed: true });
    act(() => result.current.shapeStore.addEntity(newShape("remote")));
    await open("a");
    await expect(getRemoteMcpTarget()!.loadSheet("b")).rejects.toThrow();
    setBroken();
    const doc = await getRemoteMcpTarget()!.loadSheet("b");
    const ids = newShapeStore({ ydoc: doc })
      .getEntities()
      .map((s) => s.id);
    expect(ids).toEqual(["b_original", "remote"]);

    let finish: (val: true) => void = () => {};
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementation(() => new Promise((r) => (finish = r)));
    let cleaning: Promise<void> | undefined;
    await act(async () => void (cleaning = result.current.cleanCurrentSheet()));
    expect(getRemoteMcpTarget()?.ready).toBe(false);
    await act(async () => {
      finish(true);
      await cleaning;
    });
    expect(getRemoteMcpTarget()).toMatchObject({ ready: true, loadFailed: false });
  });

  test("should open a blank sheet after disconnecting the workspace that is unavailable", async () => {
    const { result, fileAccess, openWorkspace } = await setup();
    await openWorkspace();
    vi.mocked(fileAccess.openSheet).mockRejectedValue(new Error("gone"));
    await act(async () => result.current.clearDiagram());
    expect(result.current.sheetLoadFailed).toBe(false);
    expect(result.current.ready).toBe(true);
  });
});
