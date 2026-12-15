import type { AppCanvasState } from "./core";
import { newAutoPanningState } from "../autoPanningState";
import { getRectCenter, IRectangle, IVec2, sub } from "okageo";
import { expandRect } from "../../../utils/geometry";

interface Option {
  ids: string[];
  duration?: number;
  scaling?: boolean;
  /**
   * When true, the viewport moves only as much as needed to show the shapes entirely.
   * When the shapes are already within the viewport, nothing happens.
   * Ignored when "scaling" is true.
   */
  ensureVisible?: boolean;
}

/**
 * Margins in screen pixels.
 * Left and right ones are larger to avoid floating panels over the canvas:
 * the sheet panel on the left and the toolbar on the right.
 */
const ENSURE_VISIBLE_MARGIN = { top: 60, right: 140, bottom: 60, left: 220 };

export function newPanToShapeState(option: Option): AppCanvasState {
  return {
    getLabel: () => "PanToShape",
    onStart(ctx) {
      if (option.ids.length === 0) return { type: "break" };

      const shapeComposite = ctx.getShapeComposite();
      const shapes = option.ids.map((id) => shapeComposite.mergedShapeMap[id]).filter((s) => s);
      const rect = shapeComposite.getWrapperRectForShapes(shapes);
      const targetRect = option.scaling ? expandRect(rect, 20) : ctx.getViewRect();
      const ensureVisible = !option.scaling && option.ensureVisible;
      const diff = ensureVisible
        ? getMinimalPanDiff(targetRect, expandRectBySides(rect, ENSURE_VISIBLE_MARGIN, ctx.getScale()))
        : sub(getRectCenter(rect), getRectCenter(targetRect));
      if (ensureVisible && diff.x === 0 && diff.y === 0) return { type: "break" };

      return () =>
        newAutoPanningState({
          viewRect: {
            x: targetRect.x + diff.x,
            y: targetRect.y + diff.y,
            width: targetRect.width,
            height: targetRect.height,
          },
          duration: option.duration,
        });
    },
    handleEvent: () => {},
  };
}

function expandRectBySides(
  rect: IRectangle,
  margin: { top: number; right: number; bottom: number; left: number },
  scale: number,
): IRectangle {
  return {
    x: rect.x - margin.left * scale,
    y: rect.y - margin.top * scale,
    width: rect.width + (margin.left + margin.right) * scale,
    height: rect.height + (margin.top + margin.bottom) * scale,
  };
}

/**
 * Returns the minimal translation of "viewRect" to make it encompass "target".
 * When "target" is larger than "viewRect" along an axis, it's centered along the axis.
 */
export function getMinimalPanDiff(viewRect: IRectangle, target: IRectangle): IVec2 {
  return {
    x: getMinimalPanDiffOnAxis(viewRect.x, viewRect.width, target.x, target.width),
    y: getMinimalPanDiffOnAxis(viewRect.y, viewRect.height, target.y, target.height),
  };
}

function getMinimalPanDiffOnAxis(vMin: number, vSize: number, tMin: number, tSize: number): number {
  if (tSize > vSize) return tMin + tSize / 2 - (vMin + vSize / 2);
  if (tMin < vMin) return tMin - vMin;
  if (tMin + tSize > vMin + vSize) return tMin + tSize - (vMin + vSize);
  return 0;
}
