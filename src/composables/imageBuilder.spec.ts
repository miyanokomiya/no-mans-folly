import { describe, test, expect } from "vitest";
import { avoidEmptyRange, getPreviewImageSize } from "./imageBuilder";

describe("avoidEmptyRange", () => {
  test("should return placeholder range when passed range is invalid", () => {
    const placeholder = { x: 0, y: 0, width: 10, height: 10 };
    expect(avoidEmptyRange({ x: -1, y: -2, width: 1, height: 2 })).toEqualRect({ x: -1, y: -2, width: 1, height: 2 });
    expect(avoidEmptyRange({ x: -1, y: -2, width: 0, height: 2 })).toEqualRect(placeholder);
    expect(avoidEmptyRange({ x: -1, y: -2, width: 1, height: 0 })).toEqualRect(placeholder);
    expect(avoidEmptyRange({ x: -1, y: -2, width: -1, height: 2 })).toEqualRect(placeholder);
    expect(avoidEmptyRange({ x: -1, y: -2, width: 1, height: -2 })).toEqualRect(placeholder);
  });
});

describe("getPreviewImageSize", () => {
  test("should return the scale and the size within the limits", () => {
    expect(getPreviewImageSize({ width: 100, height: 50 })).toEqual({ scale: 2, width: 200, height: 100 });
    expect(getPreviewImageSize({ width: 784, height: 3136 })).toEqual({ scale: 0.5, width: 392, height: 1568 });
    expect(getPreviewImageSize({ width: 15680, height: 1 })).toEqual({ scale: 0.1, width: 1568, height: 1 });
    const square = getPreviewImageSize({ width: 3000, height: 3000 });
    expect(square.width).toBe(1108);
    expect(square.height).toBe(1108);
    expect(square.scale).toBeCloseTo(0.3695);
    expect(getPreviewImageSize({ width: 0, height: 0 })).toEqual({ scale: 2, width: 2, height: 2 });
  });
});
