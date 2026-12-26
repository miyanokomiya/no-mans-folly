import type { Shape } from "../models";
import type { ShapeComposite } from "../composables/shapeComposite";
import { canJoinGeneralLayout } from "../composables/shapeHandlers/layoutHandler";
import { createShape, getCommonStruct } from "../shapes";
import { type AlignBoxShape, isAlignBoxShape, isAlignHorizontal } from "../shapes/align/alignBox";
import { isGroupShape } from "../shapes/group";
import { isLineShape } from "../shapes/line";
import { isTreeRootShape } from "../shapes/tree/treeRoot";
import { createFillStyle } from "../utils/fillStyle";
import { generateUuid } from "../utils/random";
import { createStrokeStyle } from "../utils/strokeStyle";
import { getStrokePatch, parsePaint, type StrokeInput } from "./style";

export const LAYOUT_DIRECTIONS = ["row", "column"] as const;
export const LAYOUT_ALIGNS = ["start", "center", "end"] as const;
export const LAYOUT_JUSTIFIES = ["start", "center", "end", "space-between", "space-around", "space-evenly"] as const;

const DEFAULT_GAP = 20;
const DEFAULT_PADDING = 20;

type LayoutSize = number | "fit";

export type LayoutOptionInput = {
  direction?: (typeof LAYOUT_DIRECTIONS)[number];
  gap?: number;
  /** Gap between lines when members wrap */
  lineGap?: number;
  padding?: number;
  align?: (typeof LAYOUT_ALIGNS)[number];
  justify?: (typeof LAYOUT_JUSTIFIES)[number];
  width?: LayoutSize;
  height?: LayoutSize;
};

export type NewLayoutInput = LayoutOptionInput &
  StrokeInput & {
    ref: string;
    x?: number;
    y?: number;
    members: string[];
    fill?: string;
  };

export type LayoutUpdateInput = LayoutOptionInput & {
  id: string;
  /** Replaces all members */
  members?: string[];
};

export type LayoutSummary = Omit<LayoutOptionInput, "padding"> & {
  /** The order is top, right, bottom, left when sides are different. */
  padding?: number | number[];
};

export function createLayout(input: NewLayoutInput, findex: string): AlignBoxShape {
  const { fill, x = 0, y = 0 } = input;
  const strokePatch = getStrokePatch(input);
  const visible = [fill, input.stroke].some((v) => v && v !== "none") || (!!strokePatch && input.stroke !== "none");
  const base = createShape<AlignBoxShape>(getCommonStruct, "align_box", {
    id: generateUuid(),
    findex,
    p: { x, y },
    direction: 1,
    baseWidth: undefined,
    baseHeight: undefined,
    fill: createFillStyle(parsePaint(fill ?? "none")),
    stroke: createStrokeStyle(strokePatch ?? { disabled: true }),
  });
  return {
    ...base,
    ...getLayoutPatch(base, {
      ...input,
      direction: input.direction ?? "row",
      gap: input.gap ?? DEFAULT_GAP,
      lineGap: input.lineGap ?? input.gap ?? DEFAULT_GAP,
      padding: input.padding ?? (visible ? DEFAULT_PADDING : 0),
    }),
  };
}

export function getLayoutPatch(layout: AlignBoxShape, input: LayoutOptionInput): Partial<AlignBoxShape> {
  const ret: Partial<AlignBoxShape> = {};
  if (input.direction || input.gap !== undefined || input.lineGap !== undefined) {
    const current = summarizeLayout(layout);
    const { direction = current.direction, gap = current.gap, lineGap = current.lineGap } = input;
    ret.direction = direction === "row" ? 1 : 0;
    [ret.gapC, ret.gapR] = direction === "row" ? [gap, lineGap] : [lineGap, gap];
  }
  if (input.padding !== undefined) ret.padding = [input.padding, input.padding, input.padding, input.padding];
  if (input.align) ret.alignItems = input.align;
  if (input.justify) ret.justifyContent = input.justify;
  if (input.width !== undefined) {
    ret.baseWidth = input.width === "fit" ? undefined : input.width;
    ret.width = ret.baseWidth ?? layout.width;
  }
  if (input.height !== undefined) {
    ret.baseHeight = input.height === "fit" ? undefined : input.height;
    ret.height = ret.baseHeight ?? layout.height;
  }
  return ret;
}

export function summarizeLayout(layout: AlignBoxShape): LayoutSummary {
  const { gapC = 0, gapR = 0, padding = [0, 0, 0, 0], baseWidth, baseHeight } = layout;
  const horizontal = isAlignHorizontal(layout.direction);
  return {
    direction: horizontal ? "row" : "column",
    gap: horizontal ? gapC : gapR,
    lineGap: horizontal ? gapR : gapC,
    padding: padding.every((v) => v === padding[0]) ? padding[0] : padding,
    align: layout.alignItems ?? "start",
    justify: layout.justifyContent ?? "start",
    width: baseWidth ?? "fit",
    height: baseHeight ?? "fit",
  };
}

/**
 * Returns the patch to make the shapes members of the layout.
 * The order of members is represented by "findex".
 */
export function getPatchToJoinLayout(
  shapeComposite: ShapeComposite,
  layoutId: string,
  memberIds: string[],
  nextFindex: () => string,
): { [id: string]: Partial<Shape> } {
  const layoutPath = [...shapeComposite.getBranchPathTo(layoutId), layoutId];
  return Object.fromEntries(
    memberIds.map((id) => {
      const shape = shapeComposite.shapeMap[id];
      const parent = shapeComposite.shapeMap[shape.parentId ?? ""];
      if (layoutPath.includes(id)) throw new Error(`Layouts can't contain themselves: ${id}`);
      if (!canJoinGeneralLayout(shapeComposite, shape) || (parent && !isAlignBoxShape(parent))) {
        throw new Error(
          `This can't be a member of layouts: ${id} (${shape.type}). Connectors, frames, and contents of groups, tables, trees and boards can't be members, but the whole group, table, tree or board can.`,
        );
      }
      assertStableBounds(shapeComposite, id);
      return [id, { parentId: layoutId, findex: nextFindex() }];
    }),
  );
}

/**
 * Bounds of some groups change whenever the layout moves them, or don't cover all of their contents.
 */
function assertStableBounds(shapeComposite: ShapeComposite, id: string) {
  if (!isGroupShape(shapeComposite.shapeMap[id])) return;

  const contents = shapeComposite.getAllBranchMergedShapes([id]);
  const ids = new Set(contents.map((s) => s.id));
  contents.forEach((s) => {
    if (isTreeRootShape(s)) {
      throw new Error(`Groups containing trees can't be members of layouts. Make the tree a member instead: ${id}`);
    }
    if (isLineShape(s) && [s.pConnection, s.qConnection].some((c) => c && !ids.has(c.id))) {
      throw new Error(
        `Groups containing connectors to shapes outside the group can't be members of layouts. Leave the connector out of the group: ${id}`,
      );
    }
  });
}

export function isLayoutMember(shapeComposite: ShapeComposite, shape: Shape): boolean {
  const parent = shapeComposite.shapeMap[shape.parentId ?? ""];
  return !!parent && isAlignBoxShape(parent);
}
