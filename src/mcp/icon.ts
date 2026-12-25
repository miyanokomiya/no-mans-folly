import { getRectCenter, type IVec2 } from "okageo";
import type { DocOutput } from "../models/document";
import type { Shape } from "../models";
import type { ShapeComposite } from "../composables/shapeComposite";
import { createShape, getCommonStruct } from "../shapes";
import { isGroupShape } from "../shapes/group";
import { type ImageShape, isImageShape } from "../shapes/image";
import { isTextShape, type TextShape } from "../shapes/text";
import { generateUuid } from "../utils/random";
import { isIconAssetId } from "./iconLibrary";
import {
  assertTextShapeContent,
  createDoc,
  getBlockAttributes,
  getInlineAttributes,
  getPatchToFitText,
  type MeasureText,
  type TextInput,
  type TextStyleInput,
} from "./text";

// The same size as icons added from the shape library.
export const DEFAULT_ICON_SIZE = 50;
export const DEFAULT_ICON_LABEL_WIDTH = 160;
const LABEL_GAP = 4;

export type NewIconInput = TextStyleInput & {
  ref: string;
  assetId: string;
  /** Left of the icon itself. The label can be wider than the icon. */
  x?: number;
  y?: number;
  size?: number;
  label?: TextInput;
  /** Max width of the label */
  maxWidth?: number;
};

/**
 * Images can't have text, so that the icon and its label are grouped.
 */
export type LabeledIcon = { group: Shape; image: ImageShape; label: TextShape };

export async function createIcon(
  input: NewIconInput,
  nextFindex: () => string,
  measureText: MeasureText,
): Promise<{ image: ImageShape; shapes: Shape[]; docs: { [id: string]: DocOutput } }> {
  const { x = 0, y = 0, size = DEFAULT_ICON_SIZE, label: text } = input;
  // Derive "findex" before anything asynchronous to keep the order.
  const [groupFindex, imageFindex, labelFindex] = [nextFindex(), nextFindex(), nextFindex()];
  const image = createShape<ImageShape>(getCommonStruct, "image", {
    id: generateUuid(),
    findex: imageFindex,
    p: { x, y },
    width: size,
    height: size,
    assetId: input.assetId,
  });
  if (text === undefined) return { image, shapes: [image], docs: {} };

  assertTextShapeContent(text, `the label of ${input.ref}`);
  const group = createShape(getCommonStruct, "group", { id: generateUuid(), findex: groupFindex });
  const base = createShape<TextShape>(getCommonStruct, "text", {
    id: generateUuid(),
    findex: labelFindex,
    parentId: group.id,
    maxWidth: input.maxWidth ?? DEFAULT_ICON_LABEL_WIDTH,
    // The label stays in the center of the icon when its text changes.
    hAlign: "center",
  });
  const doc = createDoc(text, getInlineAttributes(input), { align: "center", ...getBlockAttributes(input) });
  const label = { ...base, ...(await getPatchToFitText(base, doc, measureText)) };
  label.p = { x: x + (size - label.width) / 2, y: y + size + LABEL_GAP };
  const groupedImage = { ...image, parentId: group.id };
  return { image: groupedImage, shapes: [group, groupedImage, label], docs: { [label.id]: doc } };
}

export function isIconShape(shape: Shape): shape is ImageShape {
  return isImageShape(shape) && !!shape.assetId && isIconAssetId(shape.assetId);
}

/**
 * "id" can be of the image, the label or their group.
 */
export function getLabeledIcon(shapeComposite: ShapeComposite, id: string): LabeledIcon | undefined {
  const shape = shapeComposite.shapeMap[id];
  if (!shape) return;
  const group = isGroupShape(shape) ? shape : shapeComposite.shapeMap[shape.parentId ?? ""];
  if (!group || !isGroupShape(group)) return;

  const children = shapeComposite.mergedShapeTreeMap[group.id].children.map((c) => shapeComposite.shapeMap[c.id]);
  const image = children.find(isIconShape);
  const label = children.find(isTextShape);
  if (children.length !== 2 || !image || !label) return;

  // Users can group an icon with other texts such as a note beside it.
  const [imageRect, labelRect] = [image, label].map((s) => shapeComposite.getWrapperRect(s));
  const center = getRectCenter(imageRect);
  const isBelow = center.y <= labelRect.y && labelRect.x <= center.x && center.x <= labelRect.x + labelRect.width;
  return isBelow ? { group, image, label } : undefined;
}

/**
 * Returns the group when the shape is an icon having a label, so that they are always handled together.
 */
export function getIconUnit(shapeComposite: ShapeComposite, shape: Shape): Shape {
  if (!isImageShape(shape)) return shape;
  const icon = getLabeledIcon(shapeComposite, shape.id);
  if (icon) return icon.group;

  // The group remains after its label is deleted.
  const parent = shapeComposite.shapeMap[shape.parentId ?? ""];
  const isOnlyChild =
    parent && isGroupShape(parent) && shapeComposite.mergedShapeTreeMap[parent.id].children.length === 1;
  return isOnlyChild ? parent : shape;
}

/**
 * The label keeps its position relative to the bottom center of the icon.
 */
export function getPatchToTransformLabeledIcon(
  shapeComposite: ShapeComposite,
  { image, label }: LabeledIcon,
  { x, y, width, height }: { x?: number; y?: number; width?: number; height?: number },
): { [id: string]: Partial<Shape> } {
  const resized = width !== undefined || height !== undefined;
  if (resized && (image.rotation || label.rotation)) throw new Error(`Rotated shapes can't be resized: ${image.id}`);

  const size = { width: width ?? image.width, height: height ?? image.height };
  const rect = shapeComposite.getWrapperRect(image);
  const p = {
    x: image.p.x + (x === undefined ? (image.width - size.width) / 2 : x - rect.x),
    y: image.p.y + (y === undefined ? 0 : y - rect.y),
  };
  const getAnchor = (p: IVec2, s: typeof size) => ({ x: p.x + s.width / 2, y: p.y + s.height });
  const [from, to] = [getAnchor(image.p, image), getAnchor(p, size)];
  return {
    [image.id]: { p, ...(resized ? size : {}) } as Partial<ImageShape>,
    [label.id]: { p: { x: label.p.x + to.x - from.x, y: label.p.y + to.y - from.y } },
  };
}
