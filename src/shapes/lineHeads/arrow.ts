import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight } from "./core";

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
      rotationOriginDistance: h,
    };
  },
});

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
