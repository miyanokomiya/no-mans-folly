import { describe, test, expect } from "vitest";
import { AffineMatrix } from "okageo";
import {
  clipLineHead,
  createLineHead,
  createLineHeadSVGClipPathCommand,
  createLineHeadSVGElementInfo,
  getLineHeadRotationOriginDistance,
  getLineHeadStruct,
  getLineHeadWrapperSrcPath,
  renderLineHead,
} from ".";

/**
 * Characterization tests for every line head type.
 * These snapshots pin the current output so that refactoring line heads doesn't change it unintentionally.
 */

const HEAD_TYPES = [
  "open",
  "closed_filled",
  "closed_blank",
  "dot_filled",
  "dot_blank",
  "dot_top_filled",
  "dot_top_blank",
  "diamond_filled",
  "diamond_blank",
  "star_stiff_filled",
  "star_stiff_blank",
  "er_one",
  "er_many",
  "er_one_only",
  "er_one_many",
  "er_zero_one",
  "er_zero_many",
];

const LINE_WIDTH = 2;

// Rotated and translated so that both rotation-aware and rotation-free heads are distinguishable.
const TRANSFORM: AffineMatrix = (() => {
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
 * Returns a canvas-like object that records method calls and style assignments.
 */
function newRecorder() {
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

describe("line heads", () => {
  test.each(HEAD_TYPES)("should keep the behavior of %s", (type) => {
    const struct = getLineHeadStruct(type);
    expect(struct.label).not.toBe("Unknown");

    const results = [undefined, 3].map((size) => {
      const head = createLineHead(type, { size });

      const renderRecorder = newRecorder();
      renderLineHead(renderRecorder.target as any, head, TRANSFORM, LINE_WIDTH);

      const clipRecorder = newRecorder();
      clipLineHead(clipRecorder.target as any, head, TRANSFORM, LINE_WIDTH);

      return round({
        size,
        render: renderRecorder.log,
        svg: createLineHeadSVGElementInfo(head, TRANSFORM, LINE_WIDTH),
        clip: clipRecorder.log,
        svgClip: createLineHeadSVGClipPathCommand(head, TRANSFORM, LINE_WIDTH),
        wrapperSrcPath: getLineHeadWrapperSrcPath(head, LINE_WIDTH),
        rotationOriginDistance: getLineHeadRotationOriginDistance(head, LINE_WIDTH),
      });
    });

    expect({
      label: struct.label,
      createdType: createLineHead(type).type,
      results,
    }).toMatchSnapshot();
  });

  test("should fall back to the empty head for unknown types", () => {
    const head = createLineHead("unknown_type");
    expect(head.type).toBe("unknown");
    expect(getLineHeadWrapperSrcPath(head, LINE_WIDTH)).toEqual([]);
    expect(createLineHeadSVGElementInfo(head, TRANSFORM, LINE_WIDTH)).toBe(undefined);
    expect(createLineHeadSVGClipPathCommand(head, TRANSFORM, LINE_WIDTH)).toBe(undefined);
    expect(getLineHeadRotationOriginDistance(head, LINE_WIDTH)).toBe(undefined);
  });
});
