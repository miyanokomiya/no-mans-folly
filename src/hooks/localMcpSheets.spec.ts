import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newSheetStore } from "../stores/sheets";
import { newShapeStore } from "../stores/shapes";
import { generateKeyBetween } from "../utils/findex";
import { useLocalMcpSheetRequests } from "./localMcpSheets";
import { watchLocalMcpSheetRequests } from "../composables/realtime/websocketChannel";

vi.mock("../composables/realtime/websocketChannel", () => ({ watchLocalMcpSheetRequests: vi.fn(() => () => {}) }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(watchLocalMcpSheetRequests).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

const getShapeStore = (sheetId: string) => newShapeStore({ ydoc: new Y.Doc({ meta: { sheetId } }) });

function setup() {
  const sheetStore = newSheetStore({ ydoc: new Y.Doc() });
  const findex = generateKeyBetween(null, null);
  sheetStore.addEntity({ id: "a", findex, name: "A" });
  sheetStore.addEntity({ id: "b", findex: generateKeyBetween(findex, null), name: "B" });
  sheetStore.selectSheet("a");
  const hook = renderHook(useLocalMcpSheetRequests, {
    initialProps: { sheetStore, shapeStore: getShapeStore("a"), ready: true },
  });
  const handlers = vi.mocked(watchLocalMcpSheetRequests).mock.calls[0][0];
  const load = async (sheetId: string, ready = true) => {
    hook.rerender({ sheetStore, shapeStore: getShapeStore(sheetId), ready });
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
    const result = track(handlers.addSheet("C"));
    await vi.advanceTimersByTimeAsync(1);
    const sheet = sheetStore.getSelectedSheet()!;
    expect(sheet.name).toBe("C");
    expect(sheetStore.getEntities().map((s) => s.name)).toEqual(["A", "C", "B"]);
    expect(result.done).toBe(false);
    await load(sheet.id);
    expect(result.value).toBe(sheet.id);
  });

  test("should not switch sheets until the current one is loaded", async () => {
    const { sheetStore, handlers, load } = setup();
    await load("a", false);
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

  test("should rename sheets and reject unknown ones", async () => {
    const { sheetStore, handlers } = setup();
    await handlers.renameSheet("b", "BB");
    expect(sheetStore.getEntity("b")?.name).toBe("BB");
    await expect(handlers.renameSheet("x", "X")).rejects.toThrow("not found");
    await expect(handlers.openSheet("x")).rejects.toThrow("not found");
  });
});
