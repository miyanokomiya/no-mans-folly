import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newDocSaver } from "./docSaver";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(option: Partial<Parameters<typeof newDocSaver>[0]> = {}) {
  let file = Y.encodeStateAsUpdate(new Y.Doc());
  const doc = new Y.Doc();
  const save = vi.fn(async (src: Y.Doc): Promise<true | undefined> => {
    file = Y.encodeStateAsUpdate(src);
    return true;
  });
  const onFailed = vi.fn();
  const saver = newDocSaver({
    doc,
    intervals: [100],
    load: async (target) => {
      Y.applyUpdate(target, file);
      return true;
    },
    save,
    isDetached: () => false,
    onFailed,
    ...option,
  });
  const read = () => {
    const ret = new Y.Doc();
    Y.applyUpdate(ret, file);
    return ret.getMap("map").toJSON();
  };
  return { doc, saver, save, onFailed, read, writeByOther: (src: Y.Doc) => (file = Y.encodeStateAsUpdate(src)) };
}

describe("newDocSaver", () => {
  test("should merge the doc into the file at intervals", async () => {
    const { doc, saver, save, read, writeByOther } = setup();
    const onPendingChange = vi.fn();
    saver.start(onPendingChange);
    const other = new Y.Doc();
    other.getMap("map").set("other", 1);
    writeByOther(other);
    doc.getMap("map").set("a", 1);
    saver.schedule();
    saver.schedule();
    expect(saver.isPending()).toBe(true);
    expect(onPendingChange).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(read()).toEqual({ a: 1, other: 1 });
    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.isPending()).toBe(false);
    expect(onPendingChange).toHaveBeenLastCalledWith(false);

    // Nothing has changed.
    saver.schedule();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("should replace the file when there's no loader", async () => {
    const { doc, saver, read, writeByOther } = setup({ load: undefined });
    const other = new Y.Doc();
    other.getMap("map").set("other", 1);
    writeByOther(other);
    doc.getMap("map").set("a", 1);
    saver.schedule();
    await saver.flush();
    expect(read()).toEqual({ a: 1 });
  });

  test("should retry until it succeeds while it's active", async () => {
    const { doc, saver, save, onFailed, read } = setup();
    saver.start(() => {});
    save.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    doc.getMap("map").set("a", 1);
    saver.schedule();
    await saver.flush();
    expect(onFailed).toHaveBeenLastCalledWith(expect.any(Error), true);
    expect(saver.isPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onFailed).toHaveBeenCalledTimes(2);
    expect(read()).toEqual({ a: 1 });
    expect(saver.isPending()).toBe(false);
  });

  test("should save pending changes when it stops, but not retry after that", async () => {
    const { doc, saver, save, onFailed } = setup();
    const onPendingChange = vi.fn();
    const stop = saver.start(onPendingChange);
    save.mockRejectedValue(new Error("offline"));
    doc.getMap("map").set("a", 1);
    saver.schedule();
    stop();
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(onFailed).toHaveBeenLastCalledWith(expect.any(Error), false);
  });

  test("should wait for the save in progress, and be pending when it fails", async () => {
    const { doc, saver, save } = setup();
    saver.start(() => {});
    save.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      throw new Error("offline");
    });
    doc.getMap("map").set("a", 1);
    saver.schedule();
    await vi.advanceTimersByTimeAsync(100);
    const settled = vi.fn();
    const settling = saver.settle().then(settled);
    await vi.advanceTimersByTimeAsync(900);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await settling;
    expect(saver.isPending()).toBe(true);
  });

  test("should not save the detached doc", async () => {
    let detached = true;
    const { saver, doc, save } = setup({ isDetached: () => detached });
    doc.getMap("map").set("a", 1);
    saver.schedule();
    await saver.flush();
    expect(save).not.toHaveBeenCalled();
    detached = false;
    saver.schedule();
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("should not save the file that can't be loaded", async () => {
    const { saver, doc, save, onFailed } = setup({ load: async () => undefined });
    doc.getMap("map").set("a", 1);
    saver.schedule();
    await saver.flush();
    expect(save).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledTimes(1);
  });
});
