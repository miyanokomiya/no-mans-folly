import { AffineMatrix, IVec2, add, applyAffine, getOuterRectangle, pathSegmentRawsToString } from "okageo";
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
  getWrapperSrcPath: (head: T, lineWidth: number) => IVec2[];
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
  getWrapperSrcPath: () => [],
};

export function getHeadBaseHeight(lineWidth: number, size = DEFAULT_HEAD_SIZE): number {
  return lineWidth * size;
}

export function defineLineHeadPolygon<T extends LineHead>(option: {
  label: string;
  create: (arg: Partial<T>) => T;
  getSrcPath: (lineWidth: number, size?: number) => IVec2[];
  filled?: boolean;
}) {
  const struct: LineHeadStruct<T> = {
    label: option.label,
    create(arg = {}) {
      return option.create(arg);
    },
    render(ctx, head, transform, lineWidth) {
      ctx.beginPath();
      applyPath(ctx, getPath(transform, lineWidth, head.size), true);

      if (option.filled) {
        const tmp = ctx.fillStyle;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        ctx.fillStyle = tmp;
      }

      ctx.stroke();
    },
    createSVGElementInfo(head, transform, lineWidth) {
      return {
        tag: "path",
        attributes: {
          d: pathSegmentRawsToString(createSVGCurvePath(getPath(transform, lineWidth, head.size), [], true)),
          fill: option.filled ? undefined : "none",
        },
      };
    },
    clip(region, head, transform, lineWidth) {
      applyPath(region, getPath(transform, lineWidth, head.size), true);
    },
    createSVGClipPathCommand(head, transform, lineWidth) {
      return pathSegmentRawsToString(createSVGCurvePath(getPath(transform, lineWidth, head.size), [], true));
    },
    getWrapperSrcPath(head, lineWidth) {
      return option.getSrcPath(lineWidth, head.size);
    },
    getRotationOriginDistance(head, lineWidth) {
      return getHeadBaseHeight(lineWidth, head.size);
    },
  };

  function getPath(transform: AffineMatrix, lineWidth: number, size?: number) {
    return option.getSrcPath(lineWidth, size).map((p) => applyAffine(transform, p));
  }

  return struct;
}

export function defineLineHeadStiffPolygon<T extends LineHead>(option: {
  label: string;
  create: (arg: Partial<T>) => T;
  getSrcPath: (lineWidth: number, size?: number) => IVec2[];
  filled?: boolean;
}) {
  const struct: LineHeadStruct<T> = {
    label: option.label,
    create(arg = {}) {
      return option.create(arg);
    },
    render(ctx, head, transform, lineWidth) {
      ctx.beginPath();
      applyPath(ctx, getPath(transform, lineWidth, head.size), true);

      if (option.filled) {
        const tmp = ctx.fillStyle;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        ctx.fillStyle = tmp;
      }

      ctx.stroke();
    },
    createSVGElementInfo(head, transform, lineWidth) {
      return {
        tag: "path",
        attributes: {
          d: pathSegmentRawsToString(createSVGCurvePath(getPath(transform, lineWidth, head.size), [], true)),
          fill: option.filled ? undefined : "none",
        },
      };
    },
    clip(region, head, transform, lineWidth) {
      applyPath(region, getPath(transform, lineWidth, head.size), true);
    },
    createSVGClipPathCommand(head, transform, lineWidth) {
      return pathSegmentRawsToString(createSVGCurvePath(getPath(transform, lineWidth, head.size), [], true));
    },
    getWrapperSrcPath(head, lineWidth) {
      return option.getSrcPath(lineWidth, head.size);
    },
  };

  function getPath(transform: AffineMatrix, lineWidth: number, size?: number) {
    return option.getSrcPath(lineWidth, size).map((p) => add({ x: transform[4], y: transform[5] }, p));
  }

  return struct;
}

/**
 * Primitive element of a line head.
 * Coordinates are local: the tip of the head is at the origin and the line extends toward -x.
 */
export type LineHeadPrimitive =
  | { kind: "path"; points: IVec2[]; closed?: boolean; filled?: boolean }
  | { kind: "circle"; c: IVec2; r: number; filled?: boolean };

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
    const t: AffineMatrix = shape.fixedRotation ? [1, 0, 0, 1, transform[4], transform[5]] : transform;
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
      getTransformed(head, transform, lineWidth).draw.forEach((p) => renderLineHeadPrimitive(ctx, p));
    },
    createSVGElementInfo(head, transform, lineWidth) {
      const elements = getTransformed(head, transform, lineWidth).draw.map(createLineHeadPrimitiveSVGElementInfo);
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
    getWrapperSrcPath(head, lineWidth) {
      const shape = def.getShape(head, lineWidth);
      return shape.bounds ?? getLineHeadPrimitivesBounds(shape.draw);
    },
    getRotationOriginDistance(head, lineWidth) {
      return def.getShape(head, lineWidth).rotationOriginDistance;
    },
  };

  return struct;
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

  ctx.stroke();
}

function createLineHeadPrimitiveSVGElementInfo(p: LineHeadPrimitive): SVGElementInfo {
  const fill = p.filled ? undefined : "none";
  switch (p.kind) {
    case "path":
      return {
        tag: "path",
        attributes: { d: pathSegmentRawsToString(createSVGCurvePath(p.points, [], p.closed)), fill },
      };
    case "circle":
      return { tag: "ellipse", attributes: { cx: p.c.x, cy: p.c.y, rx: p.r, ry: p.r, fill } };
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
