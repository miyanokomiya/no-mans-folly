import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight, getHeadStrokeRatio, LineHeadPrimitive } from "./core";

export const LineHeadOpen = defineLineHead<LineHead>({
  label: "Open",
  create: (arg) => ({ ...arg, type: "open" }),
  getShape(head, lineWidth) {
    const h = getHeadBaseHeight(lineWidth, head.size);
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
      // The line runs to the tip, so its edges stick out of the thin wings.
      // => Clip the protruding parts to sharpen the line along the wings.
      clip: getHeadStrokeRatio(head) < 1 ? [getOpenArrowTipClip(h, lineWidth)] : undefined,
      rotationOriginDistance: h,
    };
  },
});

/**
 * Returns the area in front of the wings that the line can reach.
 * The area should be as small as possible since it clips every part of the line including self-overlapping ones.
 */
function getOpenArrowTipClip(h: number, lineWidth: number): LineHeadPrimitive {
  const halfW = lineWidth / 2;
  // Where the wing gets as wide as the line. Beyond it, the line stays inside the wings.
  const wingX = -Math.min(h, halfW * 2);
  const wingY = (-wingX / h) * (h / 2);
  // Cover line caps sticking out of the tip as well.
  const front = halfW;
  return {
    kind: "path",
    points: [
      { x: 0, y: 0 },
      { x: wingX, y: wingY },
      { x: wingX, y: halfW },
      { x: front, y: halfW },
      { x: front, y: -halfW },
      { x: wingX, y: -halfW },
      { x: wingX, y: -wingY },
    ],
    closed: true,
  };
}

function definePolygonHead(type: string, label: string, getPoints: (h: number) => IVec2[], filled: boolean) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape(head, lineWidth) {
      const h = getHeadBaseHeight(lineWidth, head.size);
      return {
        draw: [{ kind: "path", points: getPoints(h), closed: true, filled }],
        rotationOriginDistance: h,
      };
    },
  });
}

function getClosedPoints(h: number): IVec2[] {
  return [
    { x: 0, y: 0 },
    { x: -h, y: -h / 2 },
    { x: -h, y: h / 2 },
  ];
}

export const LineHeadClosedFilledStruct = definePolygonHead("closed_filled", "ClosedFilled", getClosedPoints, true);
export const LineHeadClosedBlankStruct = definePolygonHead("closed_blank", "ClosedBlank", getClosedPoints, false);

function getDiamondPoints(h: number): IVec2[] {
  return [
    { x: 0, y: 0 },
    { x: -h / 2, y: -h / 2 },
    { x: -h, y: 0 },
    { x: -h / 2, y: h / 2 },
  ];
}

export const LineHeadDiamondFilled = definePolygonHead("diamond_filled", "DiamondFilled", getDiamondPoints, true);
export const LineHeadDiamondBlank = definePolygonHead("diamond_blank", "DiamondBlank", getDiamondPoints, false);

function getStealthPoints(h: number): IVec2[] {
  return [
    { x: 0, y: 0 },
    { x: -h, y: -h / 2 },
    { x: -h * 0.7, y: 0 },
    { x: -h, y: h / 2 },
  ];
}

export const LineHeadStealthFilled = definePolygonHead("stealth_filled", "StealthFilled", getStealthPoints, true);
export const LineHeadStealthBlank = definePolygonHead("stealth_blank", "StealthBlank", getStealthPoints, false);

function getSquarePoints(h: number): IVec2[] {
  return [
    { x: 0, y: -h / 2 },
    { x: 0, y: h / 2 },
    { x: -h, y: h / 2 },
    { x: -h, y: -h / 2 },
  ];
}

export const LineHeadSquareFilled = definePolygonHead("square_filled", "SquareFilled", getSquarePoints, true);
export const LineHeadSquareBlank = definePolygonHead("square_blank", "SquareBlank", getSquarePoints, false);

export const LineHeadBar = defineLineHead<LineHead>({
  label: "Bar",
  create: (arg) => ({ ...arg, type: "bar" }),
  getShape(head, lineWidth) {
    const h = getHeadBaseHeight(lineWidth, head.size);
    return {
      draw: [
        {
          kind: "path",
          points: [
            { x: 0, y: -h / 2 },
            { x: 0, y: h / 2 },
          ],
        },
      ],
      // Give some depth so that the bar can be hit.
      bounds: [
        { x: 0, y: -h / 2 },
        { x: 0, y: h / 2 },
        { x: -h / 4, y: h / 2 },
        { x: -h / 4, y: -h / 2 },
      ],
      // Leave the rotation origin undefined so that the bar follows the tangent at the tip.
    };
  },
});

export const LineHeadCross = defineLineHead<LineHead>({
  label: "Cross",
  create: (arg) => ({ ...arg, type: "cross" }),
  getShape(head, lineWidth) {
    const h = getHeadBaseHeight(lineWidth, head.size);
    return {
      draw: [
        {
          kind: "path",
          points: [
            { x: -h, y: -h / 2 },
            { x: 0, y: h / 2 },
          ],
        },
        {
          kind: "path",
          points: [
            { x: -h, y: h / 2 },
            { x: 0, y: -h / 2 },
          ],
        },
      ],
      rotationOriginDistance: h,
    };
  },
});

/**
 * A slash crossing the line near the tip.
 */
export const LineHeadSlash = defineLineHead<LineHead>({
  label: "Slash",
  create: (arg) => ({ ...arg, type: "slash" }),
  getShape(head, lineWidth) {
    const h = getHeadBaseHeight(lineWidth, head.size);
    return {
      draw: [
        {
          kind: "path",
          points: [
            { x: -h * 0.75, y: h / 2 },
            { x: -h * 0.25, y: -h / 2 },
          ],
        },
      ],
      // Give some depth so that the slash can be hit.
      bounds: [
        { x: -h * 0.75, y: -h / 2 },
        { x: -h * 0.25, y: -h / 2 },
        { x: -h * 0.25, y: h / 2 },
        { x: -h * 0.75, y: h / 2 },
      ],
      rotationOriginDistance: h,
    };
  },
});

/**
 * A hollow circle touching the tip with a plus inside it.
 */
export const LineHeadCirclePlus = defineLineHead<LineHead>({
  label: "CirclePlus",
  create: (arg) => ({ ...arg, type: "circle_plus" }),
  getShape(head, lineWidth) {
    const h = getHeadBaseHeight(lineWidth, head.size);
    const r = h / 2;
    return {
      draw: [
        { kind: "circle", c: { x: -r, y: 0 }, r },
        {
          kind: "path",
          points: [
            { x: -h, y: 0 },
            { x: 0, y: 0 },
          ],
        },
        {
          kind: "path",
          points: [
            { x: -r, y: -r },
            { x: -r, y: r },
          ],
        },
      ],
      rotationOriginDistance: h,
    };
  },
});
