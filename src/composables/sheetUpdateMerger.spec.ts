import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newSheetUpdateMerger } from "./sheetUpdateMerger";
import { newFileInMemoryAccess } from "./fileInMemoryAccess";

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
    trackSave: async (save) => {
      await save;
    },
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

  test("should skip malformed updates, and tell whether any update isn't saved yet", async () => {
    const { fileAccess } = await setup();
    const onPendingChange = vi.fn();
    const merger = newSheetUpdateMerger({
      fileAccess,
      intervals: INTERVALS,
      trackSave: async (save) => void (await save),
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
    expect(merger.take("a")).toHaveLength(1);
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
    expect(merger.take("a")).toEqual([]);
  });
});
