import { describe, test, expect } from "vitest";
import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight, getLineHeadPrimitivesBounds, LineHeadPrimitive } from "./core";
import { captureLineHead, newCanvasRecorder, TEST_LINE_WIDTH, TEST_TRANSFORM } from "./testUtils";
import { LineHeadClosedFilledStruct } from "./closed";
import { LineHeadOpen } from "./open";
import { LineHeadDotFilled } from "./dot";
import { LineHeadDotTopBlank } from "./dot_top";
import { LineHeadStarStiffFilled } from "./star_stiff";
import { LineHeadErOne } from "./er_one";
import { LineHeadErZeroOne } from "./er_zero_one";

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
    expect(struct.getWrapperSrcPath(create(), 1)).toEqual([{ x: 1, y: 2 }]);
    expect(struct.getRotationOriginDistance?.(create(), 1)).toBe(7);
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

/**
 * Existing heads rebuilt with "defineLineHead" should behave the same as the originals.
 * This verifies the primitives can express every kind of current head.
 */
describe("defineLineHead: equivalence to existing heads", () => {
  function erClipRect(h: number, lineWidth: number): LineHeadPrimitive {
    return {
      kind: "path",
      closed: true,
      points: [
        { x: -h, y: -h / 2 },
        { x: lineWidth / 2, y: -h / 2 },
        { x: lineWidth / 2, y: h / 2 },
        { x: -h, y: h / 2 },
      ],
    };
  }

  const cases = [
    {
      name: "closed_filled: closed polygon with fill",
      original: LineHeadClosedFilledStruct,
      rebuilt: defineLineHead({
        label: "ClosedFilled",
        create: (arg) => ({ ...arg, type: "closed_filled" }),
        getShape(head, lw) {
          const h = getHeadBaseHeight(lw, head.size);
          return {
            draw: [
              {
                kind: "path",
                points: [
                  { x: 0, y: 0 },
                  { x: -h, y: -h / 2 },
                  { x: -h, y: h / 2 },
                ],
                closed: true,
                filled: true,
              },
            ],
            rotationOriginDistance: h,
          };
        },
      }),
    },
    {
      name: "open: open polyline without clipping",
      original: LineHeadOpen,
      rebuilt: defineLineHead({
        label: "Open",
        create: (arg) => ({ ...arg, type: "open" }),
        getShape(head, lw) {
          const h = getHeadBaseHeight(lw, head.size);
          return {
            draw: [
              {
                kind: "path",
                points: [
                  { x: -h, y: -h / 2 },
                  { x: 0, y: 0 },
                  { x: -h, y: h / 2 },
                ],
              },
            ],
            rotationOriginDistance: h,
          };
        },
      }),
    },
    {
      name: "dot_filled: circle on the tip without rotation",
      original: LineHeadDotFilled,
      rebuilt: defineLineHead({
        label: "DotFilled",
        create: (arg) => ({ ...arg, type: "dot_filled" }),
        getShape(head, lw) {
          const r = getHeadBaseHeight(lw, head.size) / 2;
          return { draw: [{ kind: "circle", c: { x: 0, y: 0 }, r, filled: true }] };
        },
      }),
    },
    {
      name: "dot_top_blank: circle behind the tip",
      original: LineHeadDotTopBlank,
      rebuilt: defineLineHead({
        label: "DotTopBlank",
        create: (arg) => ({ ...arg, type: "dot_top_blank" }),
        getShape(head, lw) {
          const r = getHeadBaseHeight(lw, head.size) / 2;
          return { draw: [{ kind: "circle", c: { x: -r, y: 0 }, r }] };
        },
      }),
    },
    {
      name: "star_stiff_filled: fixed rotation",
      original: LineHeadStarStiffFilled,
      rebuilt: defineLineHead({
        label: "StartStiffFilled",
        create: (arg) => ({ ...arg, type: "star_stiff_filled" }),
        getShape(head, lw) {
          return {
            draw: [
              {
                kind: "path",
                points: LineHeadStarStiffFilled.getWrapperSrcPath(head, lw),
                closed: true,
                filled: true,
              },
            ],
            fixedRotation: true,
          };
        },
      }),
    },
    {
      name: "er_one: multiple primitives with explicit clip and bounds",
      original: LineHeadErOne,
      rebuilt: defineLineHead({
        label: "EROne",
        create: (arg) => ({ ...arg, type: "er_one" }),
        getShape(head, lw) {
          const h = getHeadBaseHeight(lw, head.size);
          const bar: IVec2[] = [
            { x: -h, y: -h / 2 },
            { x: -h, y: h / 2 },
          ];
          return {
            draw: [
              {
                kind: "path",
                points: [
                  { x: -h, y: 0 },
                  { x: 0, y: 0 },
                ],
              },
              { kind: "path", points: bar },
            ],
            clip: [erClipRect(h, lw)],
            bounds: bar,
            rotationOriginDistance: h,
          };
        },
      }),
    },
    {
      name: "er_zero_one: mixed primitives with multiple clips",
      original: LineHeadErZeroOne,
      rebuilt: defineLineHead({
        label: "ERZeroOne",
        create: (arg) => ({ ...arg, type: "er_zero_one" }),
        getShape(head, lw) {
          const h = getHeadBaseHeight(lw, head.size);
          const circle: LineHeadPrimitive = { kind: "circle", c: { x: -1.5 * h, y: 0 }, r: h / 2 };
          const bar: LineHeadPrimitive = {
            kind: "path",
            points: [
              { x: -h / 2, y: -h / 2 },
              { x: -h / 2, y: h / 2 },
            ],
          };
          return {
            draw: [
              bar,
              {
                kind: "path",
                points: [
                  { x: -h, y: 0 },
                  { x: 0, y: 0 },
                ],
              },
              circle,
            ],
            clip: [erClipRect(h, lw), circle],
            bounds: getLineHeadPrimitivesBounds([bar, circle]),
            rotationOriginDistance: 1.5 * h,
          };
        },
      }),
    },
  ];

  test.each(cases)("$name", ({ original, rebuilt }) => {
    [undefined, 3].forEach((size) => {
      const head = original.create({ size });
      expect(captureLineHead(rebuilt as any, head, TEST_TRANSFORM, TEST_LINE_WIDTH)).toEqual(
        captureLineHead(original, head, TEST_TRANSFORM, TEST_LINE_WIDTH),
      );
    });
  });
});
