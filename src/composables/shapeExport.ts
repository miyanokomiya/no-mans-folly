import { isFrameShape } from "../shapes/frame";
import { isFrameAlignGroupShape } from "../shapes/frameGroups/frameAlignGroup";
import { isGroupShape } from "../shapes/group";
import { getIntRectFromFloatRect } from "../utils/geometry";
import { getRootShapeIdsByFrame, getRootShapeIdsByFrameGroup } from "./frame";
import { getAllShapeRangeWithinComposite, newShapeComposite, ShapeComposite } from "./shapeComposite";

export function escapeFilename(src: string): string {
  return src.replace(/[^a-z0-9]/gi, "_").toLowerCase();
}

/**
 * Make sure "filename" is already valid.
 */
export function saveFileInWeb(file: string, filename: string) {
  const a = document.createElement("a");
  a.href = file;
  a.download = filename;
  a.style.display = "none";
  a.click();
}

export function getExportParamsForSelectedShapes(
  shapeComposite: ShapeComposite,
  targetIds: string[],
  withMeta = false,
) {
  // Get source shapes regarding frame shapes.
  const sourceIdSet = new Set(targetIds);
  targetIds.forEach((id) => {
    const s = shapeComposite.shapeMap[id];
    if (isFrameShape(s)) {
      getRootShapeIdsByFrame(shapeComposite, s).forEach((idInFrame) => sourceIdSet.add(idInFrame));
    } else if (isFrameAlignGroupShape(s)) {
      getRootShapeIdsByFrameGroup(shapeComposite, s).forEach((idInFrameGroup) => sourceIdSet.add(idInFrameGroup));
    }
  });

  // Selection order shouldn't affect the order of exported shapes.
  const sourceIds = sortByDocumentOrder(shapeComposite, Array.from(sourceIdSet));
  const sortedTargetIds = sortByDocumentOrder(shapeComposite, targetIds);

  // Get target range based on target shapes.
  // Shapes sticking out frames can be cut off since the range is based on directly selected shapes.
  // "noExport" property of frames and frame groups only hides themselves, so their bounds still define the range.
  // Ignore "noExport" property when meta info is required.
  const rangeShapeComposite = withMeta
    ? shapeComposite.getSubShapeComposite(sortedTargetIds)
    : getSubShapeCompositeWithoutNoExport(shapeComposite, sortedTargetIds, true);
  const range = getIntRectFromFloatRect(getAllShapeRangeWithinComposite(rangeShapeComposite, true));

  // Ignore "noExport" property when meta info is required.
  const targetShapeComposite = withMeta
    ? shapeComposite.getSubShapeComposite(sourceIds)
    : getSubShapeCompositeWithoutNoExport(shapeComposite, sourceIds);
  return { targetShapeComposite, range };
}

function sortByDocumentOrder(shapeComposite: ShapeComposite, ids: string[]): string[] {
  const indexMap = new Map(shapeComposite.shapes.map((s, i) => [s.id, i]));
  return ids.toSorted((a, b) => (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0));
}

export function getExportParamsForSelectedRange(
  shapeComposite: ShapeComposite,
  targetIds: string[],
  excludeIdSet?: Set<string>,
  withMeta = false,
) {
  const srcShapes = shapeComposite.getAllBranchMergedShapes(targetIds);
  // Get currently selected range.
  // Unlike "getExportParamsForSelectedShapes", this function prioritizes visually selected range.
  // => Even if target shapes have "noExport" property, their bounds affect the range.
  const range = getIntRectFromFloatRect(shapeComposite.getWrapperRectForShapes(srcShapes, true));
  // Frame groups are just containers of frames, so they shouldn't be the targets.
  const rangeTargetIds = shapeComposite
    .getShapesOverlappingRect(shapeComposite.shapes, range)
    .filter((s) => !excludeIdSet?.has(s.id) && !isFrameAlignGroupShape(s))
    .map((s) => s.id);
  const targetShapeComposite = withMeta
    ? shapeComposite.getSubShapeComposite(rangeTargetIds)
    : getSubShapeCompositeWithoutNoExport(shapeComposite, rangeTargetIds);
  return { targetShapeComposite, range };
}

/**
 * Returns sub shape composite of the shapes and their descendants, excluding shapes having "noExport" property and their descendants.
 * => "noExport" children of target parents are excluded as well.
 * => Group shapes losing all their children are excluded as well, since they have no appearance by themselves.
 * Shapes on frames aren't children of the frames, so they remain regardless of the frames' "noExport" property.
 * Frames in frame groups are children of the groups, so they follow the groups' "noExport" property.
 * When "keepFrames" is true, frames and frame groups having "noExport" property are kept as well.
 */
function getSubShapeCompositeWithoutNoExport(
  shapeComposite: ShapeComposite,
  ids: string[],
  keepFrames = false,
): ShapeComposite {
  const subShapeComposite = shapeComposite.getSubShapeComposite(ids);
  const noExportIds = subShapeComposite.shapes
    .filter((s) => {
      if (!s.noExport) return false;
      return !keepFrames || !(isFrameShape(s) || isFrameAlignGroupShape(s));
    })
    .map((s) => s.id);
  if (noExportIds.length === 0) return subShapeComposite;

  const noExportAllIdSet = new Set(subShapeComposite.getAllBranchMergedShapes(noExportIds).map((s) => s.id));
  let shapes = subShapeComposite.shapes.filter((s) => !noExportAllIdSet.has(s.id));
  // Repeat to deal with nested groups.
  while (true) {
    const parentIdSet = new Set(shapes.map((s) => s.parentId));
    const next = shapes.filter((s) => !isGroupShape(s) || parentIdSet.has(s.id));
    if (next.length === shapes.length) break;
    shapes = next;
  }

  return newShapeComposite({
    getStruct: shapeComposite.getShapeStruct,
    shapes,
  });
}
