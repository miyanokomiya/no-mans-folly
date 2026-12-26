import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useEffect } from "react";
import * as Y from "yjs";
import { newFileInMemoryAccess } from "../composables/fileInMemoryAccess";
import { DIAGRAM_FILE_NAME } from "../utils/fileAccess";
import { newSheetStore } from "../stores/sheets";
import { newShapeStore } from "../stores/shapes";
import { createShape, getCommonStruct } from "../shapes";
import { newDiagramStore } from "../stores/diagram";
import { Shape } from "../models";
import { AssetAPI } from "../composables/assetAPI";

// The endpoint is derived from this when the module is loaded.
vi.stubEnv("API_HOST", "http://localhost/");
const { usePersistence } = await import("./persistence");
const { getRemoteMcpTarget } = await import("../composables/realtime/remoteMcpTarget");
const websocketChannel = await import("../composables/realtime/websocketChannel");
const { WS_UPDATE_ORIGIN } = websocketChannel;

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

/** Joins the room with a fake connection. */
async function connect(onSend: (data: any) => void) {
  const ws = Object.assign(new EventTarget(), { send: (data: string) => onSend(JSON.parse(data)), close: () => {} });
  vi.stubGlobal(
    "WebSocket",
    vi.fn(function () {
      return ws;
    }),
  );
  const connecting = websocketChannel.initWSClient({ canHost: true, roomId: "room" });
  ws.dispatchEvent(new Event("open"));
  await connecting;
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

  // What components use to load assets when shapes change.
  const assetAPIsOnShapeChange: AssetAPI[] = [];
  const { result } = renderHook(() => {
    const persistence = usePersistence({ generateUuid: () => "new", fileAccess });
    const { sheetStore, openSheet, ready, shapeStore, assetAPI } = persistence;
    useEffect(() => {
      return shapeStore.watch(() => assetAPIsOnShapeChange.push(assetAPI));
    }, [shapeStore, assetAPI]);
    // The app opens the selected sheet in this way.
    useEffect(() => {
      return sheetStore.watchSelected(() => {
        const sheet = sheetStore.getSelectedSheet();
        if (ready && sheet) openSheet(sheet.id);
      });
    }, [sheetStore, openSheet, ready]);
    return persistence;
  });
  await act(async () => result.current.setWorkspaceType("local"));
  const open = (id: string) => act(async () => result.current.openSheet(id));
  return {
    result,
    fileAccess,
    assetAPIsOnShapeChange,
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
    const saveOriginal = fileAccess.overwriteSheetDoc;
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValue(new Error("full"));
    await act(async () => result.current.retryOpenSheet());
    await wait();
    expect(await readIds("b")).toEqual(["b_original"]);
    expect(result.current.mergePending).toBe(true);

    save.mockImplementation(saveOriginal);
    await open("a");
    await wait();
    expect(await readIds("b")).toEqual(["b_original", "remote"]);
    expect(result.current.mergePending).toBe(false);
  });

  describe("when saving fails", () => {
    async function setupOpened() {
      const ret = await setup();
      await ret.openWorkspace();
      const { result, fileAccess } = ret;
      const save = vi.spyOn(fileAccess, "overwriteSheetDoc");
      const saveOriginal = save.getMockImplementation()!;
      return {
        ...ret,
        save,
        fail: () => save.mockRejectedValue(new Error("offline")),
        recover: () => save.mockImplementation(saveOriginal),
        add: (id: string) => act(() => result.current.shapeStore.addEntity(newShape(id))),
      };
    }

    test("should save changes later when another sheet opens after the failure", async () => {
      const { result, readIds, open, wait, getIds, fail, recover, add } = await setupOpened();
      fail();
      add("x");
      await wait();
      add("y");
      await wait();
      expect(result.current.syncStatus).toBe("unknownerror");
      expect(result.current.mergePending).toBe(true);

      await open("b");
      await wait();
      expect(await readIds("a")).toEqual(["a_original"]);
      expect(result.current.mergePending).toBe(true);
      expect(result.current.syncStatus).toBe("ok");

      recover();
      await act(async () => void (await vi.advanceTimersByTimeAsync(60000)));
      expect(await readIds("a")).toEqual(["a_original", "x", "y"]);
      expect(await readIds("b")).toEqual(["b_original"]);
      expect(result.current.mergePending).toBe(false);

      await open("a");
      expect(getIds()).toEqual(["a_original", "x", "y"]);
    });

    test("should keep changes when the save on opening another sheet fails", async () => {
      const { readIds, open, wait, getIds, fail, recover, add } = await setupOpened();
      fail();
      add("x");
      await open("b");
      // The changes are available even while they can't be saved.
      await open("a");
      expect(getIds()).toEqual(["a_original", "x"]);
      expect(await readIds("a")).toEqual(["a_original"]);

      recover();
      await act(async () => void (await vi.advanceTimersByTimeAsync(60000)));
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "x"]);
    });

    test("should save the open sheet again without waiting for the next change", async () => {
      const { result, readIds, wait, save, fail, recover, add } = await setupOpened();
      fail();
      add("x");
      await wait();
      expect(result.current.savePending.sheet).toBe(true);
      recover();
      await act(async () => void (await vi.advanceTimersByTimeAsync(60000)));
      expect(await readIds("a")).toEqual(["a_original", "x"]);
      expect(result.current.syncStatus).toBe("ok");
      expect(result.current.savePending.sheet).toBe(false);
      expect(result.current.mergePending).toBe(false);

      save.mockClear();
      await act(async () => void (await vi.advanceTimersByTimeAsync(300000)));
      expect(save).not.toHaveBeenCalled();
    });

    test("should save the diagram again without waiting for the next change", async () => {
      const { result, fileAccess, wait } = await setupOpened();
      vi.spyOn(fileAccess, "overwriteDiagramDoc").mockRejectedValueOnce(new Error("offline"));
      act(() => result.current.sheetStore.patchEntity("b", { name: "renamed" }));
      await wait();
      await wait();
      const doc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, doc);
      expect(newSheetStore({ ydoc: doc }).getEntity("b")?.name).toBe("renamed");
      expect(result.current.savePending.diagram).toBe(false);
    });

    test("should not bring the previous content back to the sheet cleaned during the failing save", async () => {
      const { result, fileAccess, readIds, open, wait, save, recover, add } = await setupOpened();
      save.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        throw new Error("offline");
      });
      add("x");
      await act(async () => void (await vi.advanceTimersByTimeAsync(5100)));
      recover();
      await act(async () => {
        const cleaning = result.current.cleanCurrentSheet();
        await vi.advanceTimersByTimeAsync(5000);
        await cleaning;
      });
      act(() => result.current.shapeStore.deleteEntities(["x"]));
      await wait();
      await open("b");
      await open("a");
      await wait();
      expect(await readIds("a")).toEqual(["a_original"]);
      const doc = new Y.Doc();
      await fileAccess.openSheet("a", doc);
      expect(doc.store.clients.size).toBe(1);
    });

    test("should stop saving to the previous workspace after it's disconnected", async () => {
      const { result, fileAccess, fail, wait, save, add } = await setupOpened();
      const saveDiagram = vi.spyOn(fileAccess, "overwriteDiagramDoc").mockRejectedValue(new Error("offline"));
      act(() => result.current.sheetStore.patchEntity("b", { name: "renamed" }));
      // Unlike the one in memory, actual workspaces lose their handles.
      let connected = true;
      vi.spyOn(fileAccess, "hasHandle").mockImplementation(() => connected);
      vi.spyOn(fileAccess, "disconnect").mockImplementation(async () => void (connected = false));
      fail();
      add("x");
      await wait();
      await act(async () => {
        await result.current.clearDiagram();
        result.current.setWorkspaceType("");
      });
      await act(async () => void (await vi.advanceTimersByTimeAsync(130000)));
      expect(result.current.mergePending).toBe(false);
      save.mockClear();
      saveDiagram.mockClear();
      await act(async () => void (await vi.advanceTimersByTimeAsync(300000)));
      expect(save).not.toHaveBeenCalled();
      expect(saveDiagram).not.toHaveBeenCalled();
    });

    test("should keep changes when the save in progress fails while joining a room", async () => {
      vi.stubGlobal("confirm", () => true);
      const newWSChannel = vi.spyOn(websocketChannel, "newWSChannel");
      const { result, fileAccess, readIds, save, add } = await setupOpened();
      // Files in actual workspaces remain after this.
      vi.spyOn(fileAccess, "disconnect").mockImplementation(async () => {});
      const failLater = async () => {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        throw new Error("offline");
      };
      save.mockImplementationOnce(failLater);
      vi.spyOn(fileAccess, "overwriteDiagramDoc").mockImplementationOnce(failLater);
      add("x");
      act(() => result.current.sheetStore.patchEntity("b", { name: "renamed" }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(5100)));
      const remote = new Y.Doc();
      newSheetStore({ ydoc: remote }).addEntity({ id: "r", findex: "r", name: "r" });
      const { openDiagram } = newWSChannel.mock.lastCall![0];
      act(() => void openDiagram(Y.encodeStateAsUpdate(remote)));
      await act(async () => void (await vi.advanceTimersByTimeAsync(50000)));
      expect(result.current.workspaceType).toBe("");
      expect(await readIds("a")).toEqual(["a_original", "x"]);
      const doc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, doc);
      expect(newSheetStore({ ydoc: doc }).getEntity("b")?.name).toBe("renamed");
    });

    test("should tell that the diagram isn't saved right after flushing fails", async () => {
      const { result, fileAccess } = await setupOpened();
      vi.spyOn(fileAccess, "overwriteDiagramDoc").mockRejectedValue(new Error("offline"));
      act(() => result.current.sheetStore.patchEntity("b", { name: "renamed" }));
      await act(async () => result.current.flushSaveThrottles());
      expect(result.current.savePending.diagram).toBe(true);
    });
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
    // Changes can be saved to the file after it's read here.
    const openSheet = fileAccess.openSheet.bind(fileAccess);
    vi.spyOn(fileAccess, "openSheet").mockImplementationOnce(async (id, doc) => {
      const res = await openSheet(id, doc);
      await vi.advanceTimersByTimeAsync(50000);
      return res;
    });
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

  test("should keep sheets in memory after opening the remote diagram or clearing the diagram", async () => {
    const newWSChannel = vi.spyOn(websocketChannel, "newWSChannel");
    vi.stubGlobal("confirm", () => true);
    const { result, open, getIds } = await setup();
    await act(async () => result.current.setWorkspaceType(""));
    const waitLong = () => act(async () => void (await vi.advanceTimersByTimeAsync(120000)));
    const openRemote = (id: string, sheetIds: string[]) => {
      const doc = new Y.Doc();
      newDiagramStore({ ydoc: doc }).patchEntity({ id });
      newSheetStore({ ydoc: doc }).addEntities(sheetIds.map((id) => ({ id, findex: id, name: id })));
      const { openDiagram } = newWSChannel.mock.lastCall![0];
      return act(async () => openDiagram(Y.encodeStateAsUpdate(doc)));
    };

    await openRemote("remote1", ["a", "b"]);
    act(() => result.current.shapeStore.addEntity(newShape("x")));
    await result.current.assetAPI.saveAsset("asset1", new Blob(["1"]));
    await open("b");
    await waitLong();
    await open("a");
    expect(getIds()).toEqual(["x"]);
    expect(await result.current.assetAPI.loadAsset("asset1")).toBeTruthy();

    // Data of the previous diagram is discarded.
    await openRemote("remote2", ["c", "d"]);
    expect(await result.current.assetAPI.loadAsset("asset1")).toBeUndefined();

    await result.current.assetAPI.saveAsset("asset2", new Blob(["2"]));
    await act(async () => result.current.clearDiagram());
    expect(await result.current.assetAPI.loadAsset("asset2")).toBeUndefined();
    act(() => result.current.shapeStore.addEntity(newShape("y")));
    await open("e");
    await waitLong();
    await open("new");
    expect(getIds()).toEqual(["y"]);
  });

  describe("updates received via the room", () => {
    async function setupRoom() {
      const context = await setup();
      const newWSChannel = vi.spyOn(websocketChannel, "newWSChannel");
      const { result, fileAccess } = context;
      // It's disconnected in the same way as actual workspaces.
      fileAccess.name = "file-system";
      await context.openWorkspace();
      const encode = (id: string) => {
        const doc = new Y.Doc();
        newShapeStore({ ydoc: doc }).addEntity(newShape(id));
        return Y.encodeStateAsUpdate(doc);
      };
      const readDiagram = async () => {
        const doc = new Y.Doc();
        await fileAccess.openDoc(DIAGRAM_FILE_NAME, doc);
        return doc;
      };
      return {
        ...context,
        newWSChannel,
        encode,
        receive: (src: string | Uint8Array) =>
          act(() =>
            Y.applyUpdate(
              result.current.shapeStore.getScope().doc!,
              typeof src === "string" ? encode(src) : src,
              WS_UPDATE_ORIGIN,
            ),
          ),
        receiveSheet: (id: string) => {
          const doc = new Y.Doc();
          newSheetStore({ ydoc: doc }).addEntity({ id, findex: id, name: id });
          act(() =>
            Y.applyUpdate(result.current.sheetStore.getScope().doc!, Y.encodeStateAsUpdate(doc), WS_UPDATE_ORIGIN),
          );
        },
        saveSheet: (id: string, update: Uint8Array) => newWSChannel.mock.lastCall![0].saveSheet(id, update),
        saveByOther: async (src: string | Uint8Array) => {
          const doc = new Y.Doc();
          await fileAccess.openSheet("a", doc);
          Y.applyUpdate(doc, typeof src === "string" ? encode(src) : src);
          await fileAccess.overwriteSheetDoc("a", doc);
        },
        readDiagram,
        readSheets: async () =>
          newSheetStore({ ydoc: await readDiagram() })
            .getEntities()
            .map((s) => s.id),
        openRemoteDiagram: (update: Uint8Array) =>
          act(async () => void (await newWSChannel.mock.lastCall![0].openDiagram(update))),
      };
    }

    test("should be saved without waiting for changes made by the user", async () => {
      const { result, readIds, receive, wait } = await setupRoom();
      receive("remote");
      expect(result.current.savePending.sheet).toBe(true);
      await wait();
      expect(result.current.savePending.sheet).toBe(false);
      expect(await readIds("a")).toEqual(["a_original", "remote"]);
    });

    test("should be merged into the file that others may have saved", async () => {
      const { result, readIds, receive, saveByOther, wait } = await setupRoom();
      receive("remote");
      await saveByOther("other");
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "other", "remote"]);

      // Changes made by the user after that are saved in the same way.
      await saveByOther("other2");
      act(() => result.current.shapeStore.addEntity(newShape("x")));
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "other", "other2", "remote", "x"]);
    });

    test("should not replace changes saved by others even when nothing has been received", async () => {
      const { result, readIds, saveByOther, wait } = await setupRoom();
      await saveByOther("other");
      act(() => result.current.shapeStore.addEntity(newShape("x")));
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "other", "x"]);
    });

    test("should not save anything when the file already has the changes", async () => {
      const { fileAccess, encode, receive, saveByOther, wait } = await setupRoom();
      const update = encode("remote");
      await saveByOther(update);
      const save = vi.spyOn(fileAccess, "overwriteSheetDoc");
      receive(update);
      await wait();
      expect(save).not.toHaveBeenCalled();
    });

    test("should not mix the previous content into the clean sheet", async () => {
      const { result, fileAccess, readIds, wait } = await setupRoom();
      act(() => result.current.shapeStore.addEntity(newShape("x")));
      await act(async () => result.current.cleanCurrentSheet());
      act(() => result.current.shapeStore.deleteEntities(["a_original"]));
      await wait();
      expect(await readIds("a")).toEqual(["x"]);
      const doc = new Y.Doc();
      await fileAccess.openSheet("a", doc);
      expect(Y.decodeStateVector(Y.encodeStateVector(doc)).size, "written only by the clean doc").toBe(1);
    });

    test("should keep the current sheet when the clean one can't be saved", async () => {
      const { result, fileAccess, readIds, wait } = await setupRoom();
      act(() => result.current.shapeStore.addEntity(newShape("x")));
      const { shapeStore } = result.current;
      vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValueOnce(new Error("offline"));
      await act(async () => result.current.cleanCurrentSheet());
      vi.spyOn(fileAccess, "overwriteSheetDoc").mockResolvedValueOnce(undefined);
      await act(async () => result.current.cleanCurrentSheet());
      expect(result.current.shapeStore).toBe(shapeStore);
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "x"]);
    });

    test("should not be saved to the workspace being opened", async () => {
      const { result, fileAccess, readSheets, readIds, encode, receive, saveSheet, receiveSheet, wait } =
        await setupRoom();
      const openDiagram = fileAccess.openDiagram.bind(fileAccess);
      vi.spyOn(fileAccess, "openDiagram").mockImplementation(async (doc) => {
        await new Promise((resolve) => setTimeout(resolve, 20000));
        return openDiagram(doc);
      });
      await act(async () => {
        const opening = result.current.openDiagramFromWorkspace();
        await vi.advanceTimersByTimeAsync(1000);
        receiveSheet("remote");
        receive("remote");
        saveSheet("b", encode("remote"));
        await vi.advanceTimersByTimeAsync(20000);
        await opening;
      });
      await wait();
      expect(await readSheets()).toEqual(["a", "b"]);
      expect(await readIds("a")).toEqual(["a_original"]);
      expect(await readIds("b")).toEqual(["b_original"]);

      // Changes of the opened one are saved as usual.
      act(() => result.current.shapeStore.addEntity(newShape("x")));
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "x"]);
    });

    test("should be saved again when another workspace can't be opened", async () => {
      const { result, fileAccess, readIds, receive, wait } = await setupRoom();
      vi.spyOn(fileAccess, "openDiagram").mockResolvedValue(undefined);
      await act(async () => void (await result.current.openDiagramFromWorkspace()));
      receive("remote");
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "remote"]);
    });

    test("should be kept when they arrive before opening another workspace is canceled", async () => {
      const { result, fileAccess, readIds, open, receive, wait, getIds } = await setupRoom();
      await act(async () => result.current.setWorkspaceType(""));
      await act(async () => result.current.setWorkspaceType("local"));
      vi.spyOn(fileAccess, "openDiagram").mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20000));
        return undefined;
      });
      await act(async () => {
        const opening = result.current.openDiagramFromWorkspace();
        await vi.advanceTimersByTimeAsync(1000);
        receive("remote");
        await vi.advanceTimersByTimeAsync(20000);
        await opening;
        result.current.setWorkspaceType("");
      });
      await wait();
      expect(await readIds("a")).toEqual(["a_original"]);
      await open("b");
      await open("a");
      expect(getIds()).toEqual(["a_original", "remote"]);
    });

    test("should have the same diagram ID as others opening the same workspace, even if the file has no ID", async () => {
      const { result, readDiagram } = await setupRoom();
      expect(result.current.diagramStore.getEntity().id).toBe("a");
      expect(newDiagramStore({ ydoc: await readDiagram() }).getEntity().id).toBe("a");
    });

    test("should not change the received diagram having no ID", async () => {
      const { result, openRemoteDiagram } = await setupRoom();
      const remote = new Y.Doc();
      newSheetStore({ ydoc: remote }).addEntity({ id: "z", findex: "z", name: "z" });
      vi.stubGlobal("confirm", () => true);
      await openRemoteDiagram(Y.encodeStateAsUpdate(remote));
      const doc = result.current.sheetStore.getScope().doc!;
      expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(remote));
    });

    test("should save changes made while closing the workspace for the remote diagram", async () => {
      const { result, fileAccess, readIds, openRemoteDiagram, wait } = await setupRoom();
      const save = fileAccess.overwriteSheetDoc.bind(fileAccess);
      vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementation(async (id, doc) => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return save(id, doc);
      });
      vi.stubGlobal("confirm", () => true);
      act(() => result.current.shapeStore.addEntity(newShape("before")));
      const remote = new Y.Doc();
      newSheetStore({ ydoc: remote }).addEntity({ id: "z", findex: "z", name: "z" });
      const { shapeStore } = result.current;
      const opening = openRemoteDiagram(Y.encodeStateAsUpdate(remote));
      await vi.advanceTimersByTimeAsync(1000);
      shapeStore.addEntity(newShape("during"));
      await vi.advanceTimersByTimeAsync(10000);
      await opening;
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "before", "during"]);
    });

    test("should not be saved when the sheet isn't in the diagram", async () => {
      const { readIds, encode, saveSheet, wait } = await setupRoom();
      act(() => {
        saveSheet("unknown", encode("remote"));
        saveSheet("b", encode("remote"));
      });
      await wait();
      expect(await readIds("unknown")).toEqual([]);
      expect(await readIds("b")).toEqual(["b_original", "remote"]);
    });

    test("should request the content of the opened sheet after being able to receive it", async () => {
      const { result, newWSChannel, open, openRemoteDiagram } = await setupRoom();
      const requests: [requested: string, bound: string][] = [];
      await connect((data) => {
        if (data.type === "sheet-sync-req") {
          requests.push([data.id, newWSChannel.mock.lastCall![0].sheetDoc.meta.sheetId]);
        }
      });
      await open("b");
      expect(requests).toEqual([["b", "b"]]);

      // The clean sheet must not receive the previous content.
      await act(async () => result.current.cleanCurrentSheet());
      expect(requests).toHaveLength(1);

      const remote = new Y.Doc();
      newSheetStore({ ydoc: remote }).addEntity({ id: "z", findex: "z", name: "z" });
      vi.stubGlobal("confirm", () => true);
      await openRemoteDiagram(Y.encodeStateAsUpdate(remote));
      expect(requests).toEqual([
        ["b", "b"],
        ["z", "z"],
      ]);
      websocketChannel.closeWSClient();
    });

    test("should leave the room when the user declines its diagram", async () => {
      const { result, openRemoteDiagram, readSheets, wait } = await setupRoom();
      vi.stubGlobal("confirm", () => false);
      await connect(() => {});
      expect(websocketChannel.getWebsocketClient()).toBeTruthy();
      const remote = new Y.Doc();
      newSheetStore({ ydoc: remote }).addEntity({ id: "z", findex: "z", name: "z" });
      await openRemoteDiagram(Y.encodeStateAsUpdate(remote));
      await wait();
      expect(websocketChannel.getWebsocketClient()).toBe(undefined);
      expect(result.current.workspaceType).toBe("local");
      expect(await readSheets()).toEqual(["a", "b"]);
    });

    test("should not overwrite the file when it can't be loaded", async () => {
      const { result, readIds, receive, saveByOther, setBroken, wait } = await setupRoom();
      receive("remote");
      await saveByOther("other");
      setBroken("a");
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "other"]);
      expect(result.current.syncStatus).toBe("unknownerror");
    });

    test("should be saved to the diagram as well", async () => {
      const { result, fileAccess, readDiagram, readSheets, wait } = await setupRoom();
      const addSheet = (doc: Y.Doc, id: string) => newSheetStore({ ydoc: doc }).addEntity({ id, findex: id, name: id });
      const remote = await readDiagram();
      addSheet(remote, "remote");
      act(() =>
        Y.applyUpdate(result.current.sheetStore.getScope().doc!, Y.encodeStateAsUpdate(remote), WS_UPDATE_ORIGIN),
      );
      const other = await readDiagram();
      addSheet(other, "other");
      await fileAccess.overwriteDiagramDoc(other);
      await wait();
      expect(await readSheets()).toEqual(["a", "b", "other", "remote"]);
    });

    test("should not be saved to the current workspace when they belong to another diagram", async () => {
      const { result, fileAccess, readIds, readSheets, openRemoteDiagram, receive, wait, getIds } = await setupRoom();
      // Even if it happens to have the same sheet ID, the file in the workspace isn't used.
      const remote = new Y.Doc();
      newSheetStore({ ydoc: remote }).addEntity({ id: "a", findex: "a", name: "a" });
      vi.stubGlobal("confirm", () => true);
      // Assets from before the workspace was opened.
      await act(async () => result.current.setWorkspaceType(""));
      await result.current.assetAPI.saveAsset("asset", new Blob(["asset"]));
      expect(await result.current.assetAPI.loadAsset("asset")).toBeTruthy();
      await act(async () => result.current.setWorkspaceType("local"));
      await openRemoteDiagram(Y.encodeStateAsUpdate(remote));
      expect(result.current.workspaceType).toBe("");
      expect(await result.current.assetAPI.loadAsset("asset")).toBe(undefined);
      expect(result.current.sheetStore.getEntities().map((s) => s.id)).toEqual(["a"]);

      const [saveSheet, saveDiagram] = [
        vi.spyOn(fileAccess, "overwriteSheetDoc"),
        vi.spyOn(fileAccess, "overwriteDiagramDoc"),
      ];
      receive("remote");
      act(() => result.current.sheetStore.patchEntity("a", { name: "renamed" }));
      await wait();
      expect(getIds()).toEqual(["remote"]);
      expect(saveSheet).not.toHaveBeenCalled();
      expect(saveDiagram).not.toHaveBeenCalled();
      expect(await readSheets()).toEqual(["a", "b"]);
      expect(await readIds("a")).toEqual(["a_original"]);
    });
  });

  test("should open a blank sheet after disconnecting the workspace that is unavailable", async () => {
    const { result, fileAccess, openWorkspace } = await setup();
    await openWorkspace();
    vi.mocked(fileAccess.openSheet).mockRejectedValue(new Error("gone"));
    await act(async () => result.current.clearDiagram());
    expect(result.current.sheetLoadFailed).toBe(false);
    expect(result.current.ready).toBe(true);
  });

  describe("saveToWorkspace", () => {
    /** Starts with a copy of the diagram in the workspace. The content of its sheets hasn't been loaded. */
    async function setupCopy() {
      const context = await setup();
      const { result, fileAccess } = context;
      const diagramDoc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, diagramDoc);
      await act(async () => result.current.setWorkspaceType(""));
      await act(async () => result.current.initDiagram(Y.encodeStateAsUpdate(diagramDoc)));
      expect(context.getIds()).toEqual([]);
      // Choosing a folder shouldn't clear it.
      const openDirectory = vi.spyOn(fileAccess, "openDirectory").mockResolvedValue(true);
      return {
        ...context,
        openDirectory,
        add: (id: string) => act(() => result.current.shapeStore.addEntity(newShape(id))),
        save: () => act(async () => await result.current.saveToWorkspace("local")),
      };
    }

    test("should merge all sheets into existing files", async () => {
      const { result, readIds, open, wait, getIds, add, save } = await setupCopy();
      add("x");
      expect(await save()).toBe(true);
      expect(result.current.workspaceType).toBe("local");
      expect(await readIds("a")).toEqual(["a_original", "x"]);
      // This has never been opened.
      expect(await readIds("b")).toEqual(["b_original"]);
      expect(getIds()).toEqual(["a_original", "x"]);

      // Shapes of the file aren't targets of undo.
      act(() => void result.current.undoManager.undo());
      expect(getIds()).toEqual(["a_original"]);
      expect(result.current.undoManager.canUndo()).toBe(false);
      add("y");
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "y"]);
      await open("b");
      expect(getIds()).toEqual(["b_original"]);
    });

    test("should let components move to the workspace before merging its content", async () => {
      const { result, assetAPIsOnShapeChange, save } = await setupCopy();
      assetAPIsOnShapeChange.length = 0;
      await save();
      expect(assetAPIsOnShapeChange.length).toBeGreaterThan(0);
      expect(assetAPIsOnShapeChange.every((api) => api === result.current.assetAPI)).toBe(true);
    });

    // Which ID remains after merging depends on client IDs unless it's specified.
    test.each([1, 2 ** 31])("should keep the ID of the current diagram: %s", async (clientID) => {
      const { result, fileAccess, save } = await setupCopy();
      const saved = new Y.Doc();
      saved.clientID = clientID;
      newDiagramStore({ ydoc: saved }).patchEntity({ id: "other" });
      await fileAccess.overwriteDiagramDoc(saved);
      act(() => result.current.diagramStore.patchEntity({ id: "current" }));
      expect(await save()).toBe(true);
      expect(result.current.diagramStore.getEntity().id).toBe("current");
      const doc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, doc);
      expect(newDiagramStore({ ydoc: doc }).getEntity().id).toBe("current");
    });

    test("should merge changes of a sheet that isn't open now", async () => {
      const { readIds, open, add, save } = await setupCopy();
      await open("b");
      add("x");
      await open("a");
      expect(await save()).toBe(true);
      expect(await readIds("a")).toEqual(["a_original"]);
      expect(await readIds("b")).toEqual(["b_original", "x"]);
    });

    test("should save everything to an empty workspace", async () => {
      const { result, fileAccess, readIds, add, save } = await setupCopy();
      await fileAccess.disconnect();
      add("x");
      expect(await save()).toBe(true);
      expect(await readIds("a")).toEqual(["x"]);
      const diagramDoc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, diagramDoc);
      expect(newSheetStore({ ydoc: diagramDoc }).getEntities()).toEqual(result.current.sheetStore.getEntities());
    });

    test("should load another sheet from the workspace when the open one has been deleted there", async () => {
      const { result, fileAccess, readIds, wait, getIds, add, save } = await setupCopy();
      const diagramDoc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, diagramDoc);
      newSheetStore({ ydoc: diagramDoc }).deleteEntities(["a"]);
      await fileAccess.overwriteDiagramDoc(diagramDoc);

      expect(await save()).toBe(true);
      expect(result.current.sheetStore.getSelectedSheet()?.id).toBe("b");
      expect(getIds()).toEqual(["b_original"]);
      add("x");
      await wait();
      expect(await readIds("b")).toEqual(["b_original", "x"]);
    });

    test("should change no file and keep current diagram when a file can't be loaded", async () => {
      const { result, fileAccess, readIds, open, setBroken, wait, getIds, add, save } = await setupCopy();
      const saveSheet = vi.spyOn(fileAccess, "overwriteSheetDoc");
      const saveDiagram = vi.spyOn(fileAccess, "overwriteDiagramDoc");
      add("x");

      setBroken("b");
      await expect(save()).rejects.toThrow("unreadable");
      setBroken();
      vi.spyOn(fileAccess, "openDoc").mockRejectedValueOnce(new Error("unreadable diagram"));
      await expect(save()).rejects.toThrow("unreadable diagram");

      expect(result.current.workspaceType).toBe("");
      add("y");
      await wait();
      expect(saveSheet).not.toHaveBeenCalled();
      expect(saveDiagram).not.toHaveBeenCalled();
      await open("b");
      await open("a");
      expect(getIds()).toEqual(["x", "y"]);

      expect(await save()).toBe(true);
      expect(await readIds("a")).toEqual(["a_original", "x", "y"]);
      expect(await readIds("b")).toEqual(["b_original"]);
    });

    test("should keep current diagram when a file can't be saved", async () => {
      const { result, fileAccess, readIds, open, getIds, add, save } = await setupCopy();
      await open("b");
      add("x");
      await open("a");
      vi.spyOn(fileAccess, "overwriteSheetDoc").mockResolvedValueOnce(true).mockResolvedValueOnce(undefined);
      await expect(save()).rejects.toThrow();
      expect(result.current.workspaceType).toBe("");
      await open("b");
      expect(getIds()).toEqual(["x"]);
      expect(await save()).toBe(true);
      expect(await readIds("b")).toEqual(["b_original", "x"]);
    });

    test("should not open the workspace when no folder is chosen", async () => {
      const { result, fileAccess, openDirectory, wait, getIds, add, save } = await setupCopy();
      const saveSheet = vi.spyOn(fileAccess, "overwriteSheetDoc");
      openDirectory.mockResolvedValue(undefined);
      add("x");
      expect(await save()).toBe(false);
      await wait();
      expect(result.current.workspaceType).toBe("");
      expect(getIds()).toEqual(["x"]);
      expect(saveSheet).not.toHaveBeenCalled();
    });

    test("should merge the diagram even when an observer of the sheet throws an error", async () => {
      const { result, fileAccess, wait, save } = await setupCopy();
      const diagramDoc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, diagramDoc);
      newSheetStore({ ydoc: diagramDoc }).addEntity({ id: "c", findex: "c", name: "c" });
      await fileAccess.overwriteDiagramDoc(diagramDoc);
      const observer = vi.fn(() => {
        throw new Error("observer");
      });
      result.current.shapeStore.watch(observer);

      expect(await save()).toBe(true);
      expect(observer).toHaveBeenCalled();
      await wait();
      const savedDoc = new Y.Doc();
      await fileAccess.openDoc(DIAGRAM_FILE_NAME, savedDoc);
      const ids = newSheetStore({ ydoc: savedDoc })
        .getEntities()
        .map((s) => s.id);
      expect(ids).toEqual(["a", "b", "c"]);
    });

    test("should not open the workspace when another sheet opens while saving", async () => {
      const { result, fileAccess, readIds, open, getIds, add } = await setupCopy();
      let finish = () => {};
      vi.spyOn(fileAccess, "overwriteDiagramDoc").mockImplementationOnce(
        () => new Promise((r) => (finish = () => r(true))),
      );
      add("x");
      let saving: Promise<unknown> | undefined;
      await act(async () => void (saving = result.current.saveToWorkspace("local").catch((e) => e)));
      await open("b");
      await act(async () => {
        finish();
        expect(await saving).toBeInstanceOf(Error);
      });
      expect(result.current.workspaceType).toBe("");
      await open("a");
      expect(getIds()).toEqual(["x"]);
      expect(await readIds("b")).toEqual(["b_original"]);
    });

    test("should save changes made while saving to an empty workspace", async () => {
      const { result, fileAccess, readIds, wait, add } = await setupCopy();
      await fileAccess.disconnect();
      let finish = () => {};
      vi.spyOn(fileAccess, "overwriteDiagramDoc").mockImplementationOnce(
        () => new Promise((r) => (finish = () => r(true))),
      );
      let saving: Promise<boolean> | undefined;
      await act(async () => void (saving = result.current.saveToWorkspace("local")));
      add("x");
      await act(async () => {
        finish();
        await saving;
      });
      await wait();
      expect(await readIds("a")).toEqual(["x"]);
    });

    test("should save changes made while saving to the workspace", async () => {
      const newWSChannel = vi.spyOn(websocketChannel, "newWSChannel");
      const { result, fileAccess, readIds, wait, getIds, add } = await setupCopy();
      const { saveSheet: receive } = newWSChannel.mock.lastCall![0];
      let finish = () => {};
      vi.spyOn(fileAccess, "overwriteDiagramDoc").mockImplementationOnce(
        () => new Promise((r) => (finish = () => r(true))),
      );
      let saving: Promise<boolean> | undefined;
      await act(async () => void (saving = result.current.saveToWorkspace("local")));
      expect(await readIds("b")).toEqual(["b_original"]);

      // Both sheets have already been saved.
      add("x");
      const remote = new Y.Doc();
      newShapeStore({ ydoc: remote }).addEntity(newShape("remote"));
      act(() => receive("b", Y.encodeStateAsUpdate(remote)));
      await result.current.assetAPI.saveAsset("asset", new Blob(["asset"]));
      await act(async () => {
        finish();
        await saving;
      });
      expect(getIds()).toEqual(["a_original", "x"]);
      expect(await fileAccess.loadAsset("asset")).toBeTruthy();
      await wait();
      expect(await readIds("a")).toEqual(["a_original", "x"]);
      expect(await readIds("b")).toEqual(["b_original", "remote"]);
    });
  });
});
