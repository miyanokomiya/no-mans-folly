import { AffineMatrix, IDENTITY_AFFINE } from "okageo";
import { LineHead } from "../../models";
import { LineHeadStruct } from "./core";
import { SVGElementInfo } from "../../utils/svgElements";

export const TEST_LINE_WIDTH = 2;

// Rotated and translated so that both rotation-aware and rotation-free heads are distinguishable.
export const TEST_TRANSFORM: AffineMatrix = (() => {
  const r = Math.PI / 6;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 10, 20];
})();

function round(v: unknown): unknown {
  if (typeof v === "number") {
    const r = Math.round(v * 1e6) / 1e6;
    return Object.is(r, -0) ? 0 : r;
  }
  if (typeof v === "string") {
    // Round numbers in path commands as well.
    return v.replace(/-?\d+\.\d+(e-?\d+)?/g, (s) => String(round(Number(s))));
  }
  if (Array.isArray(v)) return v.map(round);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, round(val)]));
  }
  return v;
}

/**
 * Drops undefined attributes since they aren't rendered.
 */
function normalizeSVGElementInfo(info?: SVGElementInfo | string): SVGElementInfo | string | undefined {
  if (!info || typeof info === "string") return info;
  return {
    tag: info.tag,
    ...(info.attributes
      ? { attributes: Object.fromEntries(Object.entries(info.attributes).filter(([, v]) => v !== undefined)) }
      : {}),
    ...(info.children ? { children: info.children.map((c) => normalizeSVGElementInfo(c)!) } : {}),
  };
}

/**
 * Returns a canvas-like object that records method calls and style assignments.
 */
export function newCanvasRecorder() {
  const log: unknown[] = [];
  const state: Record<string, unknown> = { fillStyle: "fill-color", strokeStyle: "stroke-color" };
  const target = new Proxy(state, {
    get(_, key) {
      if (typeof key !== "string") return undefined;
      if (key in state) return state[key];
      return (...args: unknown[]) => log.push([key, ...args]);
    },
    set(_, key, value) {
      if (typeof key !== "string") return false;
      state[key] = value;
      log.push([`set:${key}`, value]);
      return true;
    },
  });
  return { target, log };
}

/**
 * Returns every output of the line head struct in comparable form.
 */
export function captureLineHead<T extends LineHead>(
  struct: LineHeadStruct<T>,
  head: T,
  transform = TEST_TRANSFORM,
  lineWidth = TEST_LINE_WIDTH,
) {
  const renderRecorder = newCanvasRecorder();
  struct.render(renderRecorder.target as any, head, transform, lineWidth);

  const clipRecorder = newCanvasRecorder();
  struct.clip(clipRecorder.target as any, head, transform, lineWidth);

  const result = {
    render: renderRecorder.log,
    svg: normalizeSVGElementInfo(struct.createSVGElementInfo(head, transform, lineWidth)),
    clip: clipRecorder.log,
    svgClip: struct.createSVGClipPathCommand(head, transform, lineWidth),
    // Untransformed to keep snapshots focused on the source shape.
    wrapperSrcPath: struct.getWrapperPath(head, IDENTITY_AFFINE, lineWidth),
    rotationOriginDistance: struct.getRotationOriginDistance?.(head, lineWidth),
  };
  return round(result) as typeof result;
}
