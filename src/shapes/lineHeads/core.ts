import { AffineMatrix, IVec2, applyAffine, getOuterRectangle, pathSegmentRawsToString } from "okageo";
import { LineHead } from "../../models";
import { SVGElementInfo } from "../../utils/svgElements";
import { applyPath, createSVGCurvePath } from "../../utils/renderer";
import { CanvasCTX } from "../../utils/types";
import { getRectPoints } from "../../utils/geometry";

// This should be 6 for backward compatibility.
export const DEFAULT_HEAD_SIZE = 6;

export interface LineHeadStruct<T extends LineHead> {
  label: string;
  create: (arg?: Partial<T>) => T;
  render: (ctx: CanvasCTX, head: T, transform: AffineMatrix, lineWidth: number) => void;
  createSVGElementInfo: (head: T, transform: AffineMatrix, lineWidth: number) => SVGElementInfo | undefined;
  clip: (region: Path2D, head: T, transform: AffineMatrix, lineWidth: number) => void;
  createSVGClipPathCommand: (head: T, transform: AffineMatrix, lineWidth: number) => string | undefined;
  /**
   * Returns the polygon wrapping the head transformed in the same way as rendering.
   */
  getWrapperPath: (head: T, transform: AffineMatrix, lineWidth: number) => IVec2[];
  /**
   * Returns the distance between the vertex and the point that is used as the origin to calculate radian of the head.
   * When undefined, it means radian of the head doesn't matter to the head type.
   */
  getRotationOriginDistance?: (head: T, lineWidth: number) => number | undefined;
}

export const LineHeadFallbackStruct: LineHeadStruct<LineHead> = {
  label: "Unknown",
  create(arg = {}) {
    return {
      ...arg,
      type: "unknown",
    };
  },
  render() {},
  createSVGElementInfo: () => undefined,
  clip() {},
  createSVGClipPathCommand: () => undefined,
  getWrapperPath: () => [],
};

export const DEFAULT_HEAD_STROKE_RATIO = 1;

/**
 * Stroke ratio only affects the stroke width of the head.
 * => The geometry of the head still derives from the line width so that the head keeps its proportions.
 */
export function getHeadStrokeRatio(head: LineHead): number {
  const ratio = head.strokeRatio;
  // Invalid values can come from external data. Canvas ignores them while SVG doesn't.
  return ratio !== undefined && Number.isFinite(ratio) && ratio > 0 ? ratio : DEFAULT_HEAD_STROKE_RATIO;
}

export function getHeadBaseHeight(lineWidth: number, size = DEFAULT_HEAD_SIZE): number {
  return lineWidth * size;
}

/**
 * Primitive element of a line head.
 * Coordinates are local: the tip of the head is at the origin and the line extends toward -x.
 */
export type LineHeadPrimitive =
  | ({ kind: "path"; points: IVec2[]; closed?: boolean } & LineHeadPrimitiveStyle)
  | ({ kind: "circle"; c: IVec2; r: number } & LineHeadPrimitiveStyle);

interface LineHeadPrimitiveStyle {
  /**
   * When true, the primitive is filled with the stroke color.
   */
  filled?: boolean;
  /**
   * When false, the primitive isn't stroked.
   * => Its visible size doesn't depend on the line width.
   */
  stroked?: boolean;
}

export interface LineHeadShape {
  /**
   * Primitives to render in order.
   * Filled primitives are filled with the stroke color.
   */
  draw: LineHeadPrimitive[];
  /**
   * Areas to clip out of the line.
   * When undefined, closed paths and circles in "draw" are used.
   * Empty array means no clipping.
   */
  clip?: LineHeadPrimitive[];
  /**
   * Polygon for hit testing and bounds.
   * When undefined, it's derived from "draw":
   * - A single path: its points
   * - A single circle: its bounding square
   * - Otherwise: the outer rectangle of all primitives
   */
  bounds?: IVec2[];
  /**
   * See "LineHeadStruct.getRotationOriginDistance".
   */
  rotationOriginDistance?: number;
  /**
   * When true, the head is only translated and never rotated.
   */
  fixedRotation?: boolean;
}

export interface LineHeadDefinition<T extends LineHead> {
  label: string;
  create: (arg: Partial<T>) => T;
  getShape: (head: T, lineWidth: number) => LineHeadShape;
}

/**
 * Derives a line head struct from its primitive-based shape.
 */
export function defineLineHead<T extends LineHead>(def: LineHeadDefinition<T>): LineHeadStruct<T> {
  function getTransformed(head: T, transform: AffineMatrix, lineWidth: number) {
    const shape = def.getShape(head, lineWidth);
    const t = getShapeTransform(shape, transform);
    return {
      shape,
      draw: shape.draw.map((p) => transformLineHeadPrimitive(t, p)),
      clip: (shape.clip ?? shape.draw.filter(isClosedLineHeadPrimitive)).map((p) => transformLineHeadPrimitive(t, p)),
    };
  }

  const struct: LineHeadStruct<T> = {
    label: def.label,
    create(arg = {}) {
      return def.create(arg);
    },
    render(ctx, head, transform, lineWidth) {
      const draw = getTransformed(head, transform, lineWidth).draw;
      const strokeWidth = getCustomStrokeWidth(head, lineWidth);
      if (strokeWidth === undefined) {
        draw.forEach((p) => renderLineHeadPrimitive(ctx, p));
        return;
      }

      ctx.lineWidth = strokeWidth;
      draw.forEach((p) => renderLineHeadPrimitive(ctx, p));
      // Restore the width so that it doesn't affect following rendering.
      ctx.lineWidth = lineWidth;
    },
    createSVGElementInfo(head, transform, lineWidth) {
      const strokeWidth = getCustomStrokeWidth(head, lineWidth);
      const elements = getTransformed(head, transform, lineWidth).draw.map((p) =>
        createLineHeadPrimitiveSVGElementInfo(p, p.stroked === false ? undefined : strokeWidth),
      );
      if (elements.length === 0) return undefined;
      return elements.length === 1 ? elements[0] : { tag: "g", children: elements };
    },
    clip(region, head, transform, lineWidth) {
      getTransformed(head, transform, lineWidth).clip.forEach((p) => clipLineHeadPrimitive(region, p));
    },
    createSVGClipPathCommand(head, transform, lineWidth) {
      const commands = getTransformed(head, transform, lineWidth).clip.map(createLineHeadPrimitiveSVGClipPathCommand);
      return commands.length > 0 ? commands.join(" ") : undefined;
    },
    getWrapperPath(head, transform, lineWidth) {
      const shape = def.getShape(head, lineWidth);
      const t = getShapeTransform(shape, transform);
      return (shape.bounds ?? getLineHeadPrimitivesBounds(shape.draw)).map((v) => applyAffine(t, v));
    },
    getRotationOriginDistance(head, lineWidth) {
      return def.getShape(head, lineWidth).rotationOriginDistance;
    },
  };

  return struct;
}

function getShapeTransform(shape: LineHeadShape, transform: AffineMatrix): AffineMatrix {
  return shape.fixedRotation ? [1, 0, 0, 1, transform[4], transform[5]] : transform;
}

function isClosedLineHeadPrimitive(p: LineHeadPrimitive): boolean {
  return p.kind === "circle" || !!p.closed;
}

function transformLineHeadPrimitive(transform: AffineMatrix, p: LineHeadPrimitive): LineHeadPrimitive {
  switch (p.kind) {
    case "path":
      return { ...p, points: p.points.map((v) => applyAffine(transform, v)) };
    case "circle":
      // Assume the transform doesn't scale.
      return { ...p, c: applyAffine(transform, p.c) };
  }
}

function renderLineHeadPrimitive(ctx: CanvasCTX, p: LineHeadPrimitive) {
  ctx.beginPath();
  switch (p.kind) {
    case "path":
      applyPath(ctx, p.points, p.closed);
      break;
    case "circle":
      ctx.arc(p.c.x, p.c.y, p.r, 0, Math.PI * 2, true);
      break;
  }

  if (p.filled) {
    const tmp = ctx.fillStyle;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();
    ctx.fillStyle = tmp;
  }

  if (p.stroked !== false) {
    ctx.stroke();
  }
}

/**
 * Returns undefined when the head should be stroked with the line width.
 * => Callers can leave the output as it is in that case.
 */
function getCustomStrokeWidth(head: LineHead, lineWidth: number): number | undefined {
  const ratio = getHeadStrokeRatio(head);
  return ratio === DEFAULT_HEAD_STROKE_RATIO ? undefined : lineWidth * ratio;
}

/**
 * "strokeWidth" should be undefined when it's the same as the line width that the parent element has.
 */
function createLineHeadPrimitiveSVGElementInfo(p: LineHeadPrimitive, strokeWidth?: number): SVGElementInfo {
  const fill = p.filled ? undefined : "none";
  // Add the attribute only when it's needed so that output of other primitives stays the same.
  const stroke = {
    ...(p.stroked === false ? { stroke: "none" } : {}),
    ...(strokeWidth !== undefined ? { "stroke-width": strokeWidth } : {}),
  };
  switch (p.kind) {
    case "path":
      return {
        tag: "path",
        attributes: { d: pathSegmentRawsToString(createSVGCurvePath(p.points, [], p.closed)), fill, ...stroke },
      };
    case "circle":
      return { tag: "ellipse", attributes: { cx: p.c.x, cy: p.c.y, rx: p.r, ry: p.r, fill, ...stroke } };
  }
}

function clipLineHeadPrimitive(region: Path2D, p: LineHeadPrimitive) {
  switch (p.kind) {
    case "path":
      applyPath(region, p.points, true);
      return;
    case "circle":
      region.moveTo(p.c.x + p.r, p.c.y);
      region.arc(p.c.x, p.c.y, p.r, 0, Math.PI * 2, true);
      return;
  }
}

function createLineHeadPrimitiveSVGClipPathCommand(p: LineHeadPrimitive): string {
  switch (p.kind) {
    case "path":
      return pathSegmentRawsToString(createSVGCurvePath(p.points, [], true));
    case "circle":
      return pathSegmentRawsToString([
        ["M", p.c.x - p.r, p.c.y],
        ["a", p.r, p.r, 0, false, false, p.r * 2, 0],
        ["a", p.r, p.r, 0, false, false, -p.r * 2, 0],
      ]);
  }
}

function getLineHeadPrimitivePoints(p: LineHeadPrimitive): IVec2[] {
  switch (p.kind) {
    case "path":
      return p.points;
    case "circle":
      return getRectPoints({ x: p.c.x - p.r, y: p.c.y - p.r, width: p.r * 2, height: p.r * 2 });
  }
}

export function getLineHeadPrimitivesBounds(primitives: LineHeadPrimitive[]): IVec2[] {
  if (primitives.length === 0) return [];
  if (primitives.length === 1) return getLineHeadPrimitivePoints(primitives[0]);
  return getRectPoints(getOuterRectangle([primitives.flatMap(getLineHeadPrimitivePoints)]));
}
