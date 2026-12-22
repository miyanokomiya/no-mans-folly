import { getOuterRectangle, getRectCenter, IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight } from "./core";

/**
 * Card suit markers: centered on the endpoint and never rotated.
 * Each outline is designed in arbitrary units and then normalized to fit a box of size 2x2 centered at the origin.
 * Outlines are single closed paths so that hollow variants don't show inner edges.
 */
function defineSuitHead(type: string, label: string, unitPoints: IVec2[], filled: boolean) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape(head, lineWidth) {
      const r = getHeadBaseHeight(lineWidth, head.size) / 2;
      return {
        draw: [{ kind: "path", points: unitPoints.map((v) => ({ x: v.x * r, y: v.y * r })), closed: true, filled }],
        fixedRotation: true,
      };
    },
  });
}

function normalizePoints(points: IVec2[]): IVec2[] {
  const rect = getOuterRectangle([points]);
  const center = getRectCenter(rect);
  const scale = 2 / Math.max(rect.width, rect.height);
  return points.map((v) => ({ x: (v.x - center.x) * scale, y: (v.y - center.y) * scale }));
}

function getAngle(c: IVec2, p: IVec2): number {
  return Math.atan2(p.y - c.y, p.x - c.x);
}

/**
 * "clockwise" is visual one in the canvas, where y-axis points down.
 */
function getArcPoints(c: IVec2, r: number, from: number, to: number, clockwise: boolean): IVec2[] {
  let d = to - from;
  if (clockwise && d < 0) d += Math.PI * 2;
  if (!clockwise && d > 0) d -= Math.PI * 2;
  const count = Math.max(2, Math.ceil(Math.abs(d) / (Math.PI / 16)));
  return [...Array(count + 1)].map((_, i) => {
    const t = from + (d * i) / count;
    return { x: c.x + Math.cos(t) * r, y: c.y + Math.sin(t) * r };
  });
}

/**
 * Returns the point where the segment leaves the circle.
 */
function getSegmentCircleExit(a: IVec2, b: IVec2, c: IVec2, r: number): IVec2 {
  const d = { x: b.x - a.x, y: b.y - a.y };
  const f = { x: a.x - c.x, y: a.y - c.y };
  const qa = d.x * d.x + d.y * d.y;
  const qb = 2 * (f.x * d.x + f.y * d.y);
  const qc = f.x * f.x + f.y * f.y - r * r;
  const t = (-qb + Math.sqrt(Math.max(0, qb * qb - 4 * qa * qc))) / (2 * qa);
  return { x: a.x + d.x * t, y: a.y + d.y * t };
}

/**
 * Returns the intersection of two circles having the same radius that is farther from "away".
 */
function getCirclesIntersection(c1: IVec2, c2: IVec2, r: number, away: IVec2): IVec2 {
  const m = { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 };
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const half = Math.hypot(dx, dy) / 2;
  const h = Math.sqrt(Math.max(0, r * r - half * half));
  const n = { x: (-dy / (half * 2)) * h, y: (dx / (half * 2)) * h };
  const p1 = { x: m.x + n.x, y: m.y + n.y };
  const p2 = { x: m.x - n.x, y: m.y - n.y };
  return Math.hypot(p1.x - away.x, p1.y - away.y) > Math.hypot(p2.x - away.x, p2.y - away.y) ? p1 : p2;
}

function mirrorX(points: IVec2[]): IVec2[] {
  return points.map((v) => ({ x: -v.x, y: v.y }));
}

/**
 * Heart made of two overlapping round lobes joined to the tip by tangent lines.
 * The notch is at the top and the tip is at the bottom.
 * When "stem" is supplied, the stem triangle hanging from the notch is merged into the outline.
 */
function getHeartPoints(stem?: { apex: IVec2; halfBase: number; baseY: number }): IVec2[] {
  const lobeC = { x: 0.45, y: 0 };
  const lobeR = 0.55;
  const tip = { x: 0, y: 1.15 };

  // Tangent point on the right lobe seen from the tip, taking the outer one.
  const tangentAngle = getAngle(lobeC, tip) - Math.acos(lobeR / Math.hypot(lobeC.x - tip.x, lobeC.y - tip.y));
  // Intersection of the two lobes on the center axis.
  const notch = { x: 0, y: -Math.sqrt(lobeR ** 2 - lobeC.x ** 2) };

  if (!stem) {
    const rightArc = getArcPoints(lobeC, lobeR, tangentAngle, getAngle(lobeC, notch), false);
    return [tip, ...rightArc, ...mirrorX(rightArc.slice(0, -1).reverse())];
  }

  const base = { x: stem.halfBase, y: stem.baseY };
  const exit = getSegmentCircleExit(stem.apex, base, lobeC, lobeR);
  const rightArc = getArcPoints(lobeC, lobeR, tangentAngle, getAngle(lobeC, exit), false);
  const right = [...rightArc, base];
  return [tip, ...right, ...mirrorX(right.slice().reverse())];
}

const HEART_POINTS = normalizePoints(getHeartPoints());

const SPADE_POINTS = normalizePoints(
  // Design it as a heart with a stem growing upward, then flip it.
  getHeartPoints({ apex: { x: 0, y: -0.1 }, halfBase: 0.38, baseY: -1.1 }).map((v) => ({ x: v.x, y: -v.y })),
);

function getCloverPoints(): IVec2[] {
  const r = 0.46;
  const top = { x: 0, y: -0.5 };
  const right = { x: 0.5, y: 0.1 };
  const stemApex = { x: 0, y: -0.1 };
  const stemBase = { x: 0.35, y: 1.1 };

  const topRight = getCirclesIntersection(top, right, r, stemApex);
  const stemRight = getSegmentCircleExit(stemApex, stemBase, right, r);
  const rightArc = getArcPoints(right, r, getAngle(right, topRight), getAngle(right, stemRight), true);
  const topArc = getArcPoints(top, r, getAngle(top, { x: -topRight.x, y: topRight.y }), getAngle(top, topRight), true);
  // Clockwise: top leaf -> right leaf -> stem -> left leaf
  const rightSide = [...rightArc, stemBase];
  return [...topArc.slice(0, -1), ...rightSide, ...mirrorX(rightSide.slice().reverse()).slice(0, -1)];
}

const CLOVER_POINTS = normalizePoints(getCloverPoints());

export const LineHeadHeartFilled = defineSuitHead("heart_filled", "HeartFilled", HEART_POINTS, true);
export const LineHeadHeartBlank = defineSuitHead("heart_blank", "HeartBlank", HEART_POINTS, false);
export const LineHeadSpadeFilled = defineSuitHead("spade_filled", "SpadeFilled", SPADE_POINTS, true);
export const LineHeadSpadeBlank = defineSuitHead("spade_blank", "SpadeBlank", SPADE_POINTS, false);
export const LineHeadCloverFilled = defineSuitHead("clover_filled", "CloverFilled", CLOVER_POINTS, true);
export const LineHeadCloverBlank = defineSuitHead("clover_blank", "CloverBlank", CLOVER_POINTS, false);
