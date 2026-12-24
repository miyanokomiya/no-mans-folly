import type { FillStyle, LineDash, StrokeStyle } from "../models";
import { hexToColor } from "../utils/color";

export const LINE_STYLES = {
  solid: undefined,
  dashed: "short",
  dotted: "dot",
} as const satisfies { [name: string]: LineDash };

export type LineStyleName = keyof typeof LINE_STYLES;

export type StrokeInput = {
  stroke?: string;
  strokeWidth?: number;
  lineStyle?: LineStyleName;
};

export function parsePaint(src: string): Partial<FillStyle & StrokeStyle> {
  return src === "none" ? { disabled: true } : { disabled: undefined, color: hexToColor(src) };
}

/**
 * Returns undefined when the input has nothing to do with the stroke.
 */
export function getStrokePatch({ stroke, strokeWidth, lineStyle }: StrokeInput): Partial<StrokeStyle> | undefined {
  const ret: Partial<StrokeStyle> = {};
  if (stroke) Object.assign(ret, parsePaint(stroke));
  if (strokeWidth !== undefined) ret.width = strokeWidth;
  if (lineStyle) ret.dash = LINE_STYLES[lineStyle];
  return Object.keys(ret).length > 0 ? ret : undefined;
}

export function getLineStyleName({ dash }: StrokeStyle): LineStyleName {
  if (!dash || dash === "solid") return "solid";
  return dash === "dot" ? "dotted" : "dashed";
}
