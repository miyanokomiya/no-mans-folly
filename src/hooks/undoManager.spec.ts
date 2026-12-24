import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createAppUndoManager, useCanUndoRedo } from "./undoManager";

function setup() {
  const map = new Y.Doc().getMap<number>("map");
  const manager = createAppUndoManager(new Y.UndoManager(map, { captureTimeout: 0 }));
  return { map, manager };
}

describe("useCanUndoRedo", () => {
  test("should follow changes, undo and redo", () => {
    const { map, manager } = setup();
    const { result } = renderHook(() => useCanUndoRedo(manager));
    expect(result.current).toEqual([false, false]);
    act(() => void map.set("a", 1));
    expect(result.current).toEqual([true, false]);
    act(manager.undo);
    expect(result.current).toEqual([false, true]);
    act(manager.redo);
    expect(result.current).toEqual([true, false]);
  });

  test("should refresh when the manager is replaced", () => {
    const [a, b] = [setup(), setup()];
    a.map.set("a", 1);
    const { result, rerender } = renderHook(({ manager }) => useCanUndoRedo(manager), { initialProps: a });
    expect(result.current).toEqual([true, false]);
    rerender(b);
    expect(result.current).toEqual([false, false]);
  });

  test("should refresh when nothing is left to revert", () => {
    const { map, manager } = setup();
    map.set("a", 1);
    // Changes having an untracked origin aren't in the history.
    map.doc!.transact(() => map.delete("a"), "other");
    const { result } = renderHook(() => useCanUndoRedo(manager));
    expect(result.current).toEqual([true, false]);
    act(manager.undo);
    expect(result.current[0]).toBe(false);
  });
});
