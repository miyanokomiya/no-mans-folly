import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newSheetUpdateMerger } from "./sheetUpdateMerger";
import { newFileInMemoryAccess } from "./fileInMemoryAccess";
import { newSheetSaveQueue } from "./sheetSaveQueue";
import { newKeyedQueue } from "../utils/stateful/keyedQueue";

const INTERVALS = [1000, 2000];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup() {
  const fileAccess = newFileInMemoryAccess();
  const original = new Y.Doc();
  original.getMap("m").set("original", 1);
  await fileAccess.overwriteSheetDoc("a", original);
  const merger = newSheetUpdateMerger({
    fileAccess,
    intervals: INTERVALS,
    saveQueue: newKeyedQueue(),
  });
  const read = async () => {
    const doc = new Y.Doc();
    await fileAccess.openSheet("a", doc);
    return doc.getMap("m").toJSON();
  };
  return { fileAccess, merger, read };
}

function getUpdate(key: string) {
  const doc = new Y.Doc();
  doc.getMap("m").set(key, 1);
  return Y.encodeStateAsUpdate(doc);
}

describe("newSheetUpdateMerger", () => {
  test("should merge every update into the file", async () => {
    const { merger, read } = await setup();
    merger.add("a", getUpdate("x"));
    merger.add("a", getUpdate("y"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await read()).toEqual({ original: 1, x: 1, y: 1 });
  });

  test("should not save the file that can't be loaded, and should try again later", async () => {
    const { fileAccess, merger, read } = await setup();
    const save = vi.spyOn(fileAccess, "overwriteSheetDoc");
    vi.spyOn(fileAccess, "openSheet").mockRejectedValueOnce(new Error("unreadable"));
    merger.add("a", getUpdate("x"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();

    merger.add("a", getUpdate("y"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(await read()).toEqual({ original: 1, x: 1, y: 1 });
  });

  test("should try again when flushing or saving fails", async () => {
    const { fileAccess, merger, read } = await setup();
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockRejectedValueOnce(new Error("full"));
    merger.add("a", getUpdate("x"));
    await merger.flush();
    expect(await read()).toEqual({ original: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await read()).toEqual({ original: 1, x: 1 });
  });

  test("should not lose updates added while merging", async () => {
    const { fileAccess, merger, read } = await setup();
    const openSheet = fileAccess.openSheet.bind(fileAccess);
    vi.spyOn(fileAccess, "openSheet").mockImplementation(async (id, doc) => {
      const res = await openSheet(id, doc);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return res;
    });
    merger.add("a", getUpdate("x"));
    const first = merger.flush();
    merger.add("a", getUpdate("y"));
    const second = merger.flush();
    await vi.advanceTimersByTimeAsync(20000);
    await Promise.all([first, second]);
    vi.mocked(fileAccess.openSheet).mockRestore();
    expect(await read()).toEqual({ original: 1, x: 1, y: 1 });
  });

  test("should read the file after other saves of the same sheet finish", async () => {
    const { fileAccess, read } = await setup();
    const saveQueue = newKeyedQueue();
    const merger = newSheetUpdateMerger({ fileAccess, intervals: INTERVALS, saveQueue });
    saveQueue.run("a", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const doc = new Y.Doc();
      doc.getMap("m").set("saved", 1);
      await fileAccess.overwriteSheetDoc("a", doc);
    });
    merger.add("a", getUpdate("x"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(await read()).toEqual({ saved: 1, x: 1 });
  });

  test("should skip malformed updates, and tell whether any update isn't saved yet", async () => {
    const { fileAccess } = await setup();
    const onPendingChange = vi.fn();
    const merger = newSheetUpdateMerger({
      fileAccess,
      intervals: INTERVALS,
      saveQueue: newKeyedQueue(),
      onPendingChange,
    });
    merger.add("a", new Uint8Array([255, 255]));
    merger.add("a", getUpdate("x"));
    expect(onPendingChange).toHaveBeenLastCalledWith(true);
    await merger.flush();
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
    const doc = new Y.Doc();
    await fileAccess.openSheet("a", doc);
    expect(doc.getMap("m").toJSON()).toEqual({ original: 1, x: 1 });
  });

  test("should keep updates of the held sheet until it's released", async () => {
    const { merger, read } = await setup();
    merger.hold("a");
    merger.add("a", getUpdate("x"));
    await merger.flush();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await read()).toEqual({ original: 1 });

    merger.hold(undefined);
    await merger.flush();
    expect(await read()).toEqual({ original: 1, x: 1 });

    merger.add("a", getUpdate("y"));
    merger.remove("a", merger.get("a"));
    await merger.flush();
    expect(await read()).toEqual({ original: 1, x: 1 });
  });

  test("should discard updates when the workspace has been disconnected", async () => {
    const { fileAccess, merger } = await setup();
    const open = vi.spyOn(fileAccess, "openSheet");
    vi.spyOn(fileAccess, "hasHandle").mockReturnValue(false);
    merger.add("a", getUpdate("x"));
    await merger.flush();
    expect(open).not.toHaveBeenCalled();
    expect(merger.get("a")).toEqual([]);
  });

  test("should keep changes that two tabs save at the same time", async () => {
    const { fileAccess, read } = await setup();
    vi.stubGlobal("navigator", { locks: newFakeLocks() });
    const wait = () => new Promise((resolve) => setTimeout(resolve, 100));
    const slowAccess = {
      hasHandle: () => true,
      openSheet: async (id: string, doc: Y.Doc) => {
        const res = await fileAccess.openSheet(id, doc);
        await wait();
        return res;
      },
      overwriteSheetDoc: async (id: string, doc: Y.Doc) => {
        await wait();
        return fileAccess.overwriteSheetDoc(id, doc);
      },
    };
    ["x", "y"].forEach((key) => {
      const saveQueue = newSheetSaveQueue();
      newSheetUpdateMerger({ fileAccess: slowAccess, intervals: INTERVALS, saveQueue }).add("a", getUpdate(key));
    });
    await vi.advanceTimersByTimeAsync(2000);
    vi.unstubAllGlobals();
    expect(await read()).toEqual({ original: 1, x: 1, y: 1 });
  });

  test("should save again when another device overwrote the file", async () => {
    const { fileAccess, read } = await setup();
    const old = new Y.Doc();
    await fileAccess.openSheet("a", old);
    const save = fileAccess.overwriteSheetDoc;
    vi.spyOn(fileAccess, "overwriteSheetDoc").mockImplementationOnce((id) => save(id, old));
    const merger = newSheetUpdateMerger({
      fileAccess: { ...fileAccess, isRemote: true },
      intervals: INTERVALS,
      saveQueue: newKeyedQueue(),
    });
    expect(await merger.save("a", getUpdate("x"))).toBe("pending");
    expect(await read()).toEqual({ original: 1 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await read()).toEqual({ original: 1, x: 1 });
    expect(merger.get("a")).toEqual([]);
  });

  test("save: should save immediately, and refuse the update when its content has been replaced", async () => {
    const { fileAccess, merger, read } = await setup();
    const doc = new Y.Doc();
    await fileAccess.openSheet("a", doc);
    const getNext = (key: string) => {
      const vector = Y.encodeStateVector(doc);
      doc.getMap("m").set(key, 1);
      return Y.encodeStateAsUpdate(doc, vector);
    };
    expect(await merger.save("a", getNext("x"))).toBe("saved");
    expect(await read()).toEqual({ original: 1, x: 1 });

    const replaced = new Y.Doc();
    replaced.getMap("m").set("replaced", 1);
    await fileAccess.overwriteSheetDoc("a", replaced);
    expect(await merger.save("a", getNext("y"))).toBe("refused");
    expect(merger.get("a")).toEqual([]);
    expect(await read()).toEqual({ replaced: 1 });
  });
});

/** Shared by all tabs. */
function newFakeLocks() {
  const queue = newKeyedQueue();
  return { request: <T>(name: string, fn: () => Promise<T>) => queue.run(name, fn) };
}
