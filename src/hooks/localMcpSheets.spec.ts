import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newSheetStore } from "../stores/sheets";
import { newShapeStore } from "../stores/shapes";
import { generateKeyBetween } from "../utils/findex";
import { type RemoteMcpTarget, setRemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import { useLocalMcpSheetRequests } from "./localMcpSheets";
import { watchLocalMcpSheetRequests } from "../composables/realtime/websocketChannel";

vi.mock("../composables/realtime/websocketChannel", () => ({
  watchLocalMcpSheetRequests: vi.fn(() => () => {}),
  getWebsocketClient: () => undefined,
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(watchLocalMcpSheetRequests).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

const getShapeStore = (sheetId: string) => newShapeStore({ ydoc: new Y.Doc({ meta: { sheetId } }) });

const base = { ready: true, loadFailed: false, blocked: false };

function setup() {
  const sheetStore = newSheetStore({ ydoc: new Y.Doc() });
  const findex = generateKeyBetween(null, null);
  sheetStore.addEntity({ id: "a", findex, name: "A" });
  sheetStore.addEntity({ id: "b", findex: generateKeyBetween(findex, null), name: "B" });
  sheetStore.selectSheet("a");
  const hook = renderHook(useLocalMcpSheetRequests, {
    initialProps: { ...base, sheetStore, shapeStore: getShapeStore("a") },
  });
  const handlers = vi.mocked(watchLocalMcpSheetRequests).mock.calls[0][0];
  const load = async (sheetId: string, option: Partial<Parameters<typeof useLocalMcpSheetRequests>[0]> = {}) => {
    hook.rerender({ ...base, sheetStore, shapeStore: getShapeStore(sheetId), ...option });
    await act(() => vi.advanceTimersByTimeAsync(1));
  };
  return { sheetStore, handlers, load };
}

/**
 * Lets tests check if the promise is still pending.
 */
function track<T>(promise: Promise<T>) {
  const ret: { value?: T; error?: string; done: boolean } = { done: false };
  promise.then(
    (value) => Object.assign(ret, { value, done: true }),
    (e) => Object.assign(ret, { error: e.message, done: true }),
  );
  return ret;
}

describe("useLocalMcpSheetRequests", () => {
  test("should add a sheet and wait until it's loaded", async () => {
    const { sheetStore, handlers, load } = setup();
    const result = track(handlers.addSheet("C", {}));
    await vi.advanceTimersByTimeAsync(1);
    const sheet = sheetStore.getSelectedSheet()!;
    expect(sheet.name).toBe("C");
    expect(sheetStore.getEntities().map((s) => s.name)).toEqual(["A", "C", "B"]);
    expect(result.done).toBe(false);
    await load(sheet.id);
    expect(result.value).toBe(sheet.id);
  });

  test("should add sheets in order without opening them", async () => {
    const { sheetStore, handlers, load } = setup();
    // It doesn't matter whether the open sheet is loaded.
    await load("a", { ready: false });
    const markSheetAsNew = vi.fn();
    const unset = setRemoteMcpTarget({ markSheetAsNew } as unknown as RemoteMcpTarget);
    const c = await handlers.addSheet("C", { background: true });
    const d = await handlers.addSheet("D", { background: true, nextTo: c });
    unset();
    expect(sheetStore.getEntities().map((s) => s.name)).toEqual(["A", "C", "D", "B"]);
    expect(sheetStore.getSelectedSheet()?.id).toBe("a");
    expect(markSheetAsNew.mock.calls).toEqual([[c], [d]]);
    await expect(handlers.addSheet("E", { background: true, nextTo: "x" })).rejects.toThrow("not found");
    expect(sheetStore.getEntities()).toHaveLength(4);
  });

  test("should not switch sheets until the current one is loaded", async () => {
    const { sheetStore, handlers, load } = setup();
    await load("a", { ready: false });
    const result = track(handlers.openSheet("b"));
    await vi.advanceTimersByTimeAsync(1);
    expect(sheetStore.getSelectedSheet()?.id).toBe("a");
    await load("a");
    expect(sheetStore.getSelectedSheet()?.id).toBe("b");
    expect(result.done).toBe(false);
    await load("b");
    expect(result).toEqual({ done: true, value: undefined });
  });

  test("should reject when the user switches sheets or the sheet isn't loaded in time", async () => {
    const { sheetStore, handlers, load } = setup();
    const switched = track(handlers.openSheet("b"));
    await vi.advanceTimersByTimeAsync(1);
    sheetStore.selectSheet("a");
    await load("a");
    expect(switched.error).toContain("switched");

    const late = track(handlers.openSheet("b"));
    await vi.advanceTimersByTimeAsync(30000);
    expect(late.error).toContain("still loading");
  });

  test("should do nothing when the sheet is already open", async () => {
    const { sheetStore, handlers } = setup();
    const fn = vi.fn();
    sheetStore.watchSelected(fn);
    await handlers.openSheet("a");
    expect(fn).not.toHaveBeenCalled();
  });

  test("should reject when the open sheet couldn't be loaded", async () => {
    const { handlers, load } = setup();
    await load("a", { loadFailed: true });
    await expect(handlers.openSheet("a")).rejects.toThrow("couldn't load");
  });

  test("should return to the previous sheet when loading failed", async () => {
    const { sheetStore, handlers, load } = setup();
    const result = track(handlers.openSheet("b"));
    await vi.advanceTimersByTimeAsync(1);
    await load("b", { loadFailed: true });
    expect(sheetStore.getSelectedSheet()?.id).toBe("a");
    expect(result.done).toBe(false);
    await load("a");
    expect(result.error).toContain("couldn't load");
  });

  test("should not touch the diagram opened after the request", async () => {
    const { sheetStore, handlers, load } = setup();
    await load("a", { ready: false });
    const result = track(handlers.addSheet("C", {}));
    const another = newSheetStore({ ydoc: new Y.Doc() });
    another.addEntity({ id: "x", findex: generateKeyBetween(null, null), name: "X" });
    await load("x", { sheetStore: another });
    expect(result.error).toContain("another diagram");
    expect([...sheetStore.getEntities(), ...another.getEntities()].map((s) => s.name)).toEqual(["A", "B", "X"]);
  });

  test("should reject requests while the workspace is being switched", async () => {
    const { handlers, load } = setup();
    await load("a", { blocked: true });
    await expect(handlers.openSheet("b")).rejects.toThrow("workspace");
    await expect(handlers.addSheet("C", {})).rejects.toThrow("workspace");
    await expect(handlers.addSheet("C", { background: true })).rejects.toThrow("workspace");
    await expect(handlers.renameSheet("b", "C")).rejects.toThrow("workspace");
  });

  test("should rename sheets and reject unknown ones", async () => {
    const { sheetStore, handlers } = setup();
    await handlers.renameSheet("b", "BB");
    expect(sheetStore.getEntity("b")?.name).toBe("BB");
    await expect(handlers.renameSheet("x", "X")).rejects.toThrow("not found");
    await expect(handlers.openSheet("x")).rejects.toThrow("not found");
  });
});
