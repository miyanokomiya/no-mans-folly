import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight, LineHeadPrimitive } from "./core";

/**
 * Rotation doesn't matter to dot heads.
 */
function defineDotHead(type: string, label: string, getCenter: (r: number) => IVec2, filled: boolean) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape(head, lineWidth) {
      const r = getHeadBaseHeight(lineWidth, head.size) / 2;
      return { draw: [{ kind: "circle", c: getCenter(r), r, filled }] };
    },
  });
}

// The center is at the tip.
const getDotCenter = (): IVec2 => ({ x: 0, y: 0 });
// The circle touches the tip.
const getDotTopCenter = (r: number): IVec2 => ({ x: -r, y: 0 });

export const LineHeadDotFilled = defineDotHead("dot_filled", "DotFilled", getDotCenter, true);
export const LineHeadDotBlank = defineDotHead("dot_blank", "DotBlank", getDotCenter, false);
export const LineHeadDotTopFilled = defineDotHead("dot_top_filled", "DotTopFilled", getDotTopCenter, true);
export const LineHeadDotTopBlank = defineDotHead("dot_top_blank", "DotTopBlank", getDotTopCenter, false);

/**
 * A ring with a filled circle inside it.
 */
export const LineHeadBullseye = defineLineHead<LineHead>({
  label: "Bullseye",
  create: (arg) => ({ ...arg, type: "bullseye" }),
  getShape(head, lineWidth) {
    const r = getHeadBaseHeight(lineWidth, head.size) / 2;
    // The ring is stroked with the line width, but the inner circle isn't.
    // => The visible gap is "r - lineWidth / 2 - innerR".
    // Keep the gap wide enough so that it doesn't get squashed when the head is small.
    const gap = Math.max(lineWidth * 0.75, r * 0.3);
    const innerR = Math.max(lineWidth / 4, r - lineWidth / 2 - gap);
    const ring: LineHeadPrimitive = { kind: "circle", c: { x: 0, y: 0 }, r };
    return {
      draw: [ring, { kind: "circle", c: { x: 0, y: 0 }, r: innerR, filled: true, stroked: false }],
      // Clip by the ring only. Nested clip paths cancel each other out by the even-odd rule.
      clip: [ring],
    };
  },
});
