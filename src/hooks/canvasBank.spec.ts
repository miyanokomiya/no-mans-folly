import { describe, expect, test } from "vitest";
import { renderHook } from "@testing-library/react";
import { useCanvasBank } from "./canvasBank";
import { ShapeStore } from "../stores/shapes";

describe("useCanvasBank", () => {
  test("should renew the bank only when the shape store changes", () => {
    const storeA = {} as ShapeStore;
    const storeB = {} as ShapeStore;
    const { result, rerender } = renderHook(({ store }) => useCanvasBank(store), { initialProps: { store: storeA } });
    const bankA = result.current;

    rerender({ store: storeA });
    expect(result.current).toBe(bankA);

    rerender({ store: storeB });
    expect(result.current).not.toBe(bankA);
  });
});
