import { describe, test, expect } from "vitest";
import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight, getLineHeadPrimitivesBounds } from "./core";
import { newCanvasRecorder } from "./testUtils";

describe("getHeadBaseHeight", () => {
  test("should return base height", () => {
    expect(getHeadBaseHeight(3)).toBe(18);
    expect(getHeadBaseHeight(3, 0)).toBe(0);
    expect(getHeadBaseHeight(3, 2)).toBe(6);
    expect(getHeadBaseHeight(3, 4)).toBe(12);
  });
});

describe("defineLineHead", () => {
  const create = (arg: Partial<LineHead> = {}) => ({ ...arg, type: "test" });
  const triangle: IVec2[] = [
    { x: 0, y: 0 },
    { x: -10, y: -5 },
    { x: -10, y: 5 },
  ];

  test("should create the head", () => {
    const struct = defineLineHead({ label: "Test", create, getShape: () => ({ draw: [] }) });
    expect(struct.label).toBe("Test");
    expect(struct.create({ size: 3 })).toEqual({ type: "test", size: 3 });
  });

  test("should render each primitive as an individual path", () => {
    const struct = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({
        draw: [
          { kind: "path", points: triangle, closed: true, filled: true },
          { kind: "circle", c: { x: -3, y: 0 }, r: 2 },
        ],
      }),
    });
    const recorder = newCanvasRecorder();
    struct.render(recorder.target as any, create(), [1, 0, 0, 1, 100, 0], 1);
    expect(recorder.log).toEqual([
      ["beginPath"],
      ["moveTo", 100, 0],
      ["lineTo", 90, -5],
      ["lineTo", 90, 5],
      ["closePath"],
      ["set:fillStyle", "stroke-color"],
      ["fill"],
      ["set:fillStyle", "fill-color"],
      ["stroke"],
      ["beginPath"],
      ["arc", 97, 0, 2, 0, Math.PI * 2, true],
      ["stroke"],
    ]);
  });

  test("should wrap SVG elements with a group only when there are multiple primitives", () => {
    const single = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({ draw: [{ kind: "circle", c: { x: 0, y: 0 }, r: 2, filled: true }] }),
    });
    expect(single.createSVGElementInfo(create(), [1, 0, 0, 1, 0, 0], 1)).toEqual({
      tag: "ellipse",
      attributes: { cx: 0, cy: 0, rx: 2, ry: 2, fill: undefined },
    });

    const multiple = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({
        draw: [
          { kind: "path", points: triangle },
          { kind: "circle", c: { x: 0, y: 0 }, r: 2 },
        ],
      }),
    });
    const info = multiple.createSVGElementInfo(create(), [1, 0, 0, 1, 0, 0], 1);
    expect(info?.tag).toBe("g");
    expect(info?.children).toHaveLength(2);

    const empty = defineLineHead({ label: "Test", create, getShape: () => ({ draw: [] }) });
    expect(empty.createSVGElementInfo(create(), [1, 0, 0, 1, 0, 0], 1)).toBe(undefined);
  });

  test("should clip closed primitives by default", () => {
    const struct = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({
        draw: [
          { kind: "path", points: triangle },
          { kind: "path", points: triangle, closed: true },
          { kind: "circle", c: { x: 0, y: 0 }, r: 2 },
        ],
      }),
    });
    const recorder = newCanvasRecorder();
    struct.clip(recorder.target as any, create(), [1, 0, 0, 1, 0, 0], 1);
    expect(recorder.log).toEqual([
      ["moveTo", 0, 0],
      ["lineTo", -10, -5],
      ["lineTo", -10, 5],
      ["closePath"],
      ["moveTo", 2, 0],
      ["arc", 0, 0, 2, 0, Math.PI * 2, true],
    ]);
    expect(struct.createSVGClipPathCommand(create(), [1, 0, 0, 1, 0, 0], 1)).toBe(
      "M 0 0 L -10 -5 L -10 5 Z M -2 0 a 2 2 0 0 0 4 0 a 2 2 0 0 0 -4 0",
    );
  });

  test("should use explicit clip primitives, and empty clip means no clipping", () => {
    const explicit = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({
        draw: [{ kind: "path", points: triangle }],
        clip: [{ kind: "path", points: triangle }],
      }),
    });
    expect(explicit.createSVGClipPathCommand(create(), [1, 0, 0, 1, 0, 0], 1)).toBe("M 0 0 L -10 -5 L -10 5 Z");

    const none = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({ draw: [{ kind: "path", points: triangle, closed: true }], clip: [] }),
    });
    const recorder = newCanvasRecorder();
    none.clip(recorder.target as any, create(), [1, 0, 0, 1, 0, 0], 1);
    expect(recorder.log).toEqual([]);
    expect(none.createSVGClipPathCommand(create(), [1, 0, 0, 1, 0, 0], 1)).toBe(undefined);
  });

  test("should skip stroking primitives whose stroked is false", () => {
    const struct = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({ draw: [{ kind: "circle", c: { x: 0, y: 0 }, r: 2, filled: true, stroked: false }] }),
    });
    const recorder = newCanvasRecorder();
    struct.render(recorder.target as any, create(), [1, 0, 0, 1, 0, 0], 1);
    expect(recorder.log).toEqual([
      ["beginPath"],
      ["arc", 0, 0, 2, 0, Math.PI * 2, true],
      ["set:fillStyle", "stroke-color"],
      ["fill"],
      ["set:fillStyle", "fill-color"],
    ]);
    expect(struct.createSVGElementInfo(create(), [1, 0, 0, 1, 0, 0], 1)?.attributes?.stroke).toBe("none");
  });

  test("should ignore rotation of the transform when fixedRotation is true", () => {
    const struct = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({ draw: [{ kind: "path", points: [{ x: -10, y: 0 }] }], fixedRotation: true }),
    });
    const recorder = newCanvasRecorder();
    struct.render(recorder.target as any, create(), [0, 1, -1, 0, 5, 6], 1);
    expect(recorder.log).toContainEqual(["moveTo", -5, 6]);
  });

  test("should return explicit bounds and rotation origin distance", () => {
    const struct = defineLineHead({
      label: "Test",
      create,
      getShape: () => ({
        draw: [{ kind: "path", points: triangle }],
        bounds: [{ x: 1, y: 2 }],
        rotationOriginDistance: 7,
      }),
    });
    expect(struct.getWrapperPath(create(), [1, 0, 0, 1, 10, 20], 1)).toEqual([{ x: 11, y: 22 }]);
    expect(struct.getRotationOriginDistance?.(create(), 1)).toBe(7);
  });

  test("should transform wrapper path in the same way as rendering", () => {
    const rotate90: [number, number, number, number, number, number] = [0, 1, -1, 0, 10, 20];
    const rotated = defineLineHead<LineHead>({
      label: "Test",
      create,
      getShape: () => ({ draw: [{ kind: "path", points: triangle }] }),
    });
    expect(rotated.getWrapperPath(create(), rotate90, 1)[1]).toEqual({ x: 15, y: 10 });

    const fixed = defineLineHead<LineHead>({
      label: "Test",
      create,
      getShape: () => ({ draw: [{ kind: "path", points: triangle }], fixedRotation: true }),
    });
    expect(fixed.getWrapperPath(create(), rotate90, 1)[1]).toEqual({ x: 0, y: 15 });
  });
});

describe("getLineHeadPrimitivesBounds", () => {
  test("should return points of the single path", () => {
    const points = [
      { x: 0, y: 0 },
      { x: -10, y: 5 },
    ];
    expect(getLineHeadPrimitivesBounds([{ kind: "path", points }])).toEqual(points);
  });

  test("should return the bounding square of the single circle", () => {
    expect(getLineHeadPrimitivesBounds([{ kind: "circle", c: { x: -2, y: 0 }, r: 2 }])).toEqual([
      { x: -4, y: -2 },
      { x: 0, y: -2 },
      { x: 0, y: 2 },
      { x: -4, y: 2 },
    ]);
  });

  test("should return the outer rectangle of multiple primitives", () => {
    expect(
      getLineHeadPrimitivesBounds([
        { kind: "path", points: [{ x: 0, y: 0 }] },
        { kind: "circle", c: { x: -10, y: 0 }, r: 2 },
      ]),
    ).toEqual([
      { x: -12, y: -2 },
      { x: 0, y: -2 },
      { x: 0, y: 2 },
      { x: -12, y: 2 },
    ]);
  });

  test("should return empty array for no primitives", () => {
    expect(getLineHeadPrimitivesBounds([])).toEqual([]);
  });
});
