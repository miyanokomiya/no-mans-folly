import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight } from "./core";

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
