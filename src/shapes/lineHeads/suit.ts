import { getOuterRectangle, getRectCenter, IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight, getLineHeadPrimitivesBounds, LineHeadPrimitive } from "./core";

/**
 * Card suit markers: centered on the endpoint and never rotated.
 * Each shape is designed in arbitrary units and then normalized to fit a box of size 2x2 centered at the origin.
 */
function defineSuitHead(type: string, label: string, unitPrimitives: LineHeadPrimitive[]) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape(head, lineWidth) {
      const r = getHeadBaseHeight(lineWidth, head.size) / 2;
      return {
        draw: unitPrimitives.map((p) => scalePrimitive(p, r)),
        fixedRotation: true,
      };
    },
  });
}

function scalePrimitive(p: LineHeadPrimitive, scale: number, origin: IVec2 = { x: 0, y: 0 }): LineHeadPrimitive {
  switch (p.kind) {
    case "path":
      return { ...p, points: p.points.map((v) => ({ x: (v.x - origin.x) * scale, y: (v.y - origin.y) * scale })) };
    case "circle":
      return { ...p, c: { x: (p.c.x - origin.x) * scale, y: (p.c.y - origin.y) * scale }, r: p.r * scale };
  }
}

function normalizePrimitives(primitives: LineHeadPrimitive[]): LineHeadPrimitive[] {
  const rect = getOuterRectangle([getLineHeadPrimitivesBounds(primitives)]);
  const center = getRectCenter(rect);
  const scale = 2 / Math.max(rect.width, rect.height);
  return primitives.map((p) => scalePrimitive(p, scale, center));
}

/**
 * Heart made of two overlapping round lobes joined to the tip by tangent lines.
 * The notch is at the top and the tip is at the bottom (canvas y-axis points down).
 */
function getHeartPoints(inverted = false): IVec2[] {
  const lobeX = 0.45;
  const lobeR = 0.55;
  const tipY = 1.15;
  const arcCount = 24;

  // Tangent point on the right lobe seen from the tip, taking the outer one.
  const d = Math.hypot(lobeX, tipY);
  const tangentAngle = Math.atan2(tipY, -lobeX) - Math.acos(lobeR / d);
  // Intersection of the two lobes on the center axis.
  const notchAngle = Math.atan2(-Math.sqrt(lobeR ** 2 - lobeX ** 2), -lobeX);

  const rightArc = [...Array(arcCount + 1)].map<IVec2>((_, i) => {
    const t = tangentAngle + ((notchAngle - tangentAngle) * i) / arcCount;
    return { x: lobeX + Math.cos(t) * lobeR, y: Math.sin(t) * lobeR };
  });
  const leftArc = rightArc
    .slice(0, -1)
    .reverse()
    .map((v) => ({ x: -v.x, y: v.y }));
  const points = [{ x: 0, y: tipY }, ...rightArc, ...leftArc];
  return inverted ? points.map((v) => ({ x: v.x, y: -v.y })) : points;
}

const HEART_UNIT = normalizePrimitives([{ kind: "path", points: getHeartPoints(), closed: true, filled: true }]);

const SPADE_UNIT = normalizePrimitives([
  { kind: "path", points: getHeartPoints(true), closed: true, filled: true },
  {
    kind: "path",
    points: [
      { x: 0, y: 0.1 },
      { x: 0.38, y: 1.1 },
      { x: -0.38, y: 1.1 },
    ],
    closed: true,
    filled: true,
  },
]);

const CLOVER_LEAF_R = 0.46;
const CLOVER_UNIT = normalizePrimitives([
  { kind: "circle", c: { x: 0, y: -0.5 }, r: CLOVER_LEAF_R, filled: true },
  { kind: "circle", c: { x: -0.5, y: 0.1 }, r: CLOVER_LEAF_R, filled: true },
  { kind: "circle", c: { x: 0.5, y: 0.1 }, r: CLOVER_LEAF_R, filled: true },
  {
    kind: "path",
    points: [
      { x: 0, y: 0 },
      { x: 0.35, y: 1.1 },
      { x: -0.35, y: 1.1 },
    ],
    closed: true,
    filled: true,
  },
]);

export const LineHeadHeartFilled = defineSuitHead("heart_filled", "HeartFilled", HEART_UNIT);
export const LineHeadSpadeFilled = defineSuitHead("spade_filled", "SpadeFilled", SPADE_UNIT);
export const LineHeadCloverFilled = defineSuitHead("clover_filled", "CloverFilled", CLOVER_UNIT);
