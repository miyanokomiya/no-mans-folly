import type { Shape } from "../models";
import type { ShapeComposite } from "../composables/shapeComposite";
import { isBoardCardShape } from "../shapes/board/boardCard";
import { isBoardColumnShape } from "../shapes/board/boardColumn";
import { isBoardLaneShape } from "../shapes/board/boardLane";
import { isBoardRootShape } from "../shapes/board/boardRoot";

export type BoardCardSummary = {
  columnId?: string;
  laneId?: string;
};

/**
 * Returns true when the shape is a column, a lane or a card arranged by its board.
 */
export function isPlacedByBoard(shapeComposite: ShapeComposite, shape: Shape): boolean {
  if (isBoardCardShape(shape)) return !!getSibling(shapeComposite, shape, shape.columnId, isBoardColumnShape);
  return (isBoardColumnShape(shape) || isBoardLaneShape(shape)) && isInBoard(shapeComposite, shape);
}

/**
 * Cards taken out of their board can keep IDs of the previous column and lane, so ignore them.
 */
export function summarizeBoardCard(shapeComposite: ShapeComposite, shape: Shape): BoardCardSummary {
  if (!isBoardCardShape(shape)) return {};
  const column = getSibling(shapeComposite, shape, shape.columnId, isBoardColumnShape);
  return {
    columnId: column?.id,
    laneId: column && getSibling(shapeComposite, shape, shape.laneId, isBoardLaneShape)?.id,
  };
}

function isInBoard(shapeComposite: ShapeComposite, shape: Shape): boolean {
  const parent = shapeComposite.shapeMap[shape.parentId ?? ""];
  return !!parent && isBoardRootShape(parent);
}

function getSibling(
  shapeComposite: ShapeComposite,
  shape: Shape,
  id: string | undefined,
  isTarget: (s: Shape) => boolean,
): Shape | undefined {
  const target = shapeComposite.shapeMap[id ?? ""];
  if (!target || !isTarget(target) || !isInBoard(shapeComposite, shape)) return;
  return target.parentId === shape.parentId ? target : undefined;
}
