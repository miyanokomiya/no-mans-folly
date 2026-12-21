import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import {
  defineLineHead,
  getHeadBaseHeight,
  getLineHeadPrimitivesBounds,
  LineHeadPrimitive,
  LineHeadShape,
} from "./core";

/**
 * Parts of ER heads.
 * "h" is the base height of the head.
 */
const parts = {
  // ER heads draw their own center line instead of using the original line.
  core: (h: number): LineHeadPrimitive => ({
    kind: "path",
    points: [
      { x: -h, y: 0 },
      { x: 0, y: 0 },
    ],
  }),
  bar: (x: number, h: number): LineHeadPrimitive => ({
    kind: "path",
    points: [
      { x, y: -h / 2 },
      { x, y: h / 2 },
    ],
  }),
  crow: (h: number): LineHeadPrimitive => ({
    kind: "path",
    points: [
      { x: 0, y: -h / 2 },
      { x: -h, y: 0 },
      { x: 0, y: h / 2 },
    ],
  }),
  zero: (h: number): LineHeadPrimitive => ({ kind: "circle", c: { x: -1.5 * h, y: 0 }, r: h / 2 }),
  // Expand a little towards the head in case curved line sticks out the area.
  clipRect: (h: number, lineWidth: number): LineHeadPrimitive => ({
    kind: "path",
    closed: true,
    points: [
      { x: -h, y: -h / 2 },
      { x: lineWidth / 2, y: -h / 2 },
      { x: lineWidth / 2, y: h / 2 },
      { x: -h, y: h / 2 },
    ],
  }),
};

function getErHeadBounds(h: number): IVec2[] {
  return [
    { x: -h, y: -h / 2 },
    { x: 0, y: -h / 2 },
    { x: 0, y: h / 2 },
    { x: -h, y: h / 2 },
  ];
}

function defineErHead(type: string, label: string, getShape: (h: number, lineWidth: number) => LineHeadShape) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape: (head, lineWidth) => getShape(getHeadBaseHeight(lineWidth, head.size), lineWidth),
  });
}

export const LineHeadErOne = defineErHead("er_one", "EROne", (h, lineWidth) => {
  const bar = parts.bar(-h, h);
  return {
    draw: [parts.core(h), bar],
    clip: [parts.clipRect(h, lineWidth)],
    bounds: getLineHeadPrimitivesBounds([bar]),
    rotationOriginDistance: h,
  };
});

export const LineHeadErMany = defineErHead("er_many", "ERMany", (h, lineWidth) => {
  const crow = parts.crow(h);
  return {
    draw: [parts.core(h), crow],
    clip: [parts.clipRect(h, lineWidth)],
    bounds: getLineHeadPrimitivesBounds([crow]),
    rotationOriginDistance: h,
  };
});

export const LineHeadErOneOnly = defineErHead("er_one_only", "EROneOnly", (h, lineWidth) => ({
  draw: [parts.core(h), parts.bar(-h, h), parts.bar(-h / 2, h)],
  clip: [parts.clipRect(h, lineWidth)],
  bounds: [
    { x: -h, y: -h / 2 },
    { x: -h / 2, y: -h / 2 },
    { x: 0, y: 0 },
    { x: -h / 2, y: h / 2 },
    { x: -h, y: h / 2 },
  ],
  rotationOriginDistance: h,
}));

export const LineHeadErOneMany = defineErHead("er_one_many", "EROneMany", (h, lineWidth) => ({
  draw: [parts.core(h), parts.bar(-h, h), parts.crow(h)],
  clip: [parts.clipRect(h, lineWidth)],
  bounds: getErHeadBounds(h),
  rotationOriginDistance: h,
}));

export const LineHeadErZeroOne = defineErHead("er_zero_one", "ERZeroOne", (h, lineWidth) => {
  const bar = parts.bar(-h / 2, h);
  const zero = parts.zero(h);
  return {
    draw: [bar, parts.core(h), zero],
    clip: [parts.clipRect(h, lineWidth), zero],
    bounds: getLineHeadPrimitivesBounds([bar, zero]),
    rotationOriginDistance: 1.5 * h,
  };
});

export const LineHeadErZeroMany = defineErHead("er_zero_many", "ERZeroMany", (h, lineWidth) => {
  const crow = parts.crow(h);
  const zero = parts.zero(h);
  return {
    draw: [parts.core(h), crow, zero],
    clip: [parts.clipRect(h, lineWidth), zero],
    bounds: getLineHeadPrimitivesBounds([crow, zero]),
    rotationOriginDistance: 1.5 * h,
  };
});
