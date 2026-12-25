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
  test("should return the scale and the size fitting the max size", () => {
    expect(getPreviewImageSize({ width: 100, height: 50 }, 1000, 2)).toEqual({ scale: 2, width: 200, height: 100 });
    expect(getPreviewImageSize({ width: 2000, height: 4000 }, 1000, 2)).toEqual({
      scale: 0.25,
      width: 500,
      height: 1000,
    });
    expect(getPreviewImageSize({ width: 10000, height: 1 }, 1000, 2)).toEqual({ scale: 0.1, width: 1000, height: 1 });
  });
});
