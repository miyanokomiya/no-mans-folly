import { expect, test, describe } from "vitest";
import { createShape, getCommonStruct } from "../../../shapes";
import { RectangleShape } from "../../../shapes/rectangle";
import { newShapeComposite } from "../../shapeComposite";
import { createInitialAppCanvasStateContext } from "../../../contexts/AppCanvasContext";
import { createStyleScheme } from "../../../models/factories";
import { getMinimalPanDiff, newPanToShapeState } from "./panToShapeState";

function getMockCtx() {
  return {
    ...createInitialAppCanvasStateContext({
      getTimestamp: Date.now,
      generateUuid: () => "id",
      getStyleScheme: createStyleScheme,
    }),
    getShapeComposite: () =>
      newShapeComposite({
        shapes: [createShape<RectangleShape>(getCommonStruct, "rectangle", { id: "a", width: 50, height: 50 })],
        getStruct: getCommonStruct,
      }),
  };
}

describe("newPanToShapeState", () => {
  describe("onStart", () => {
    test("should break when no id is provided", () => {
      const ctx = getMockCtx();
      const target = newPanToShapeState({ ids: [] });
      const res = target.onStart?.(ctx) as any;
      expect(res).toEqual({ type: "break" });
    });

    test("should move to AutoPanning state when ids are provided", () => {
      const ctx = getMockCtx();
      const target = newPanToShapeState({ ids: ["a"] });
      const res = target.onStart?.(ctx) as any;
      expect(res.toString()).contains("newAutoPanningState");
    });

    test("ensureVisible: should break when the shapes are within the viewport", () => {
      const ctx = { ...getMockCtx(), getViewRect: () => ({ x: -300, y: -100, width: 600, height: 300 }) };
      const target = newPanToShapeState({ ids: ["a"], ensureVisible: true });
      const res = target.onStart?.(ctx) as any;
      expect(res).toEqual({ type: "break" });
    });

    test("ensureVisible: should move to AutoPanning state when the shapes are out of the viewport", () => {
      const ctx = { ...getMockCtx(), getViewRect: () => ({ x: 40, y: 0, width: 100, height: 100 }) };
      const target = newPanToShapeState({ ids: ["a"], ensureVisible: true });
      const res = target.onStart?.(ctx) as any;
      expect(res.toString()).contains("newAutoPanningState");
    });
  });
});

describe("getMinimalPanDiff", () => {
  const viewRect = { x: 0, y: 0, width: 100, height: 100 };

  test("should return zero when the target is within the viewport", () => {
    expect(getMinimalPanDiff(viewRect, { x: 10, y: 10, width: 50, height: 50 })).toEqual({ x: 0, y: 0 });
    expect(getMinimalPanDiff(viewRect, viewRect)).toEqual({ x: 0, y: 0 });
  });

  test("should move only along the axis where the target sticks out", () => {
    expect(getMinimalPanDiff(viewRect, { x: 80, y: 60, width: 50, height: 20 })).toEqual({ x: 30, y: 0 });
    expect(getMinimalPanDiff(viewRect, { x: 10, y: -30, width: 20, height: 50 })).toEqual({ x: 0, y: -30 });
  });

  test("should move minimally along both axes when the target sticks out of both", () => {
    expect(getMinimalPanDiff(viewRect, { x: -20, y: 90, width: 30, height: 30 })).toEqual({ x: -20, y: 20 });
  });

  test("should center the target along the axis where it's larger than the viewport", () => {
    expect(getMinimalPanDiff(viewRect, { x: -50, y: 10, width: 300, height: 20 })).toEqual({ x: 50, y: 0 });
  });
});
