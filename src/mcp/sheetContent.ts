import { type IVec2, isSame, multiAffines } from "okageo";
import * as Y from "yjs";
import type { FillStyle, Shape, Size, StrokeStyle } from "../models";
import type { DocAttributes, DocDelta, DocOutput } from "../models/document";
import { canGroupShapes, getNextShapeComposite, type ShapeComposite } from "../composables/shapeComposite";
import { getEntityPatchByDelete, getPatchByLayouts, getPatchInfoByLayouts } from "../composables/shapeLayoutHandler";
import { resizeShapeTrees } from "../composables/shapeResizing";
import {
  canHaveText,
  createShape,
  getCommonStruct,
  resizeOnTextEdit,
  shouldResizeOnTextEdit,
  updateCommonStyle,
} from "../shapes";
import type { EllipseShape } from "../shapes/ellipse";
import { getLinePath, isLineShape, type LineShape } from "../shapes/line";
import type { CapsuleShape } from "../shapes/polygons/capsule";
import type { RoundedRectangleShape } from "../shapes/polygons/roundedRectangle";
import type { RectangleShape } from "../shapes/rectangle";
import { isTextShape, type TextShape } from "../shapes/text";
import { isLineLabelShape } from "../shapes/utils/lineLabel";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { colorToHex, hexToColor, rednerRGBA } from "../utils/color";
import { createFillStyle } from "../utils/fillStyle";
import { generateKeyBetween } from "../utils/findex";
import { generateUuid } from "../utils/random";
import { mapFilter, mapReduce } from "../utils/commons";
import { createStrokeStyle, getStrokeWidth } from "../utils/strokeStyle";
import { flatTree } from "../utils/tree";
import { getInitialOutput } from "../utils/texts/textEditor";
import {
  type ConnectorInput,
  createConnector,
  getConnectorPatch,
  getHeadName,
  getLabelAttributes,
  type LabelPlacement,
  placeLabel,
} from "./connector";
import { getLineStyleName, getStrokePatch, type LineStyleName, parsePaint, type StrokeInput } from "./style";

export const ADDABLE_SHAPE_TYPES = [
  "rectangle",
  "rounded_rectangle",
  "ellipse",
  "rhombus",
  "hexagon",
  "parallelogram",
  "triangle",
  "capsule",
  "cylinder",
  "document_symbol",
] as const;

/**
 * Returns the size of the text wrapped at "maxWidth".
 */
export type MeasureText = (doc: DocOutput, maxWidth: number) => Promise<Size>;

export type TextStyleInput = {
  fontSize?: number;
  bold?: boolean;
  textColor?: string;
  textAlign?: "left" | "center" | "right";
  textVerticalAlign?: "top" | "middle" | "bottom";
};

export type NewShapeInput = TextStyleInput &
  StrokeInput & {
    ref: string;
    type: (typeof ADDABLE_SHAPE_TYPES)[number];
    x: number;
    y: number;
    width: number;
    height: number;
    text?: string;
    fill?: string;
  };

export type NewTextInput = TextStyleInput & {
  ref: string;
  x: number;
  y: number;
  maxWidth?: number;
  text: string;
};

export type LabelInput = TextStyleInput & {
  text: string;
  position?: number;
  placement?: LabelPlacement;
};

export type NewConnectorInput = ConnectorInput & {
  ref?: string;
  from: string | IVec2;
  to: string | IVec2;
  labels?: LabelInput[];
};

export type NewGroupInput = {
  ref: string;
  members: string[];
};

export type ShapeUpdateInput = TextStyleInput &
  StrokeInput & {
    id: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    maxWidth?: number;
    text?: string;
    fill?: string;
  };

export type ConnectorUpdateInput = ConnectorInput & {
  id: string;
  /** Replaces all labels of the connector */
  labels?: LabelInput[];
};

type Bounds = { x: number; y: number; width: number; height: number };

export type ConnectorSummary = {
  id: string;
  path: IVec2[];
  labels?: { id: string; bounds: Bounds }[];
};

export type ShapeSummary = {
  id: string;
  type: string;
  bounds: Bounds;
  rotation?: number;
  locked?: boolean;
  parentId?: string;
  maxWidth?: number;
  text?: string;
  fontSize?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  lineStyle?: LineStyleName;
  from?: string;
  to?: string;
  route?: "straight" | "elbow";
  startHead?: string;
  endHead?: string;
  path?: IVec2[];
};

export function summarizeSheet(
  ydoc: Y.Doc,
  offset: number,
  limit: number,
): { total: number; nextOffset?: number; shapes: ShapeSummary[] } {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const shapeComposite = shapeStore.shapeComposite;
    const docMap = documentStore.getDocMap();
    const total = shapeComposite.shapes.length;
    // Children are rendered along with their parent.
    const sorted = flatTree(shapeComposite.mergedShapeTree).map((t) => shapeComposite.shapeMap[t.id]);
    const shapes = sorted.slice(offset, offset + limit).map<ShapeSummary>((s) => {
      const { fill, stroke } = s as { fill?: FillStyle; stroke?: StrokeStyle };
      const line = isLineShape(s) ? s : undefined;
      // Undefined properties are omitted when this is converted to JSON.
      return {
        id: s.id,
        type: s.type,
        bounds: getRoundedBounds(shapeComposite, s),
        rotation: s.rotation ? round(s.rotation) : undefined,
        locked: s.locked,
        parentId: s.parentId,
        maxWidth: isTextShape(s) ? round(s.maxWidth) : undefined,
        text: getPlainText(docMap[s.id]) || undefined,
        fontSize: findTextAttributes(docMap[s.id])?.size ?? undefined,
        fill: fill && !fill.disabled ? colorToHex(fill.color) : undefined,
        stroke: stroke && !stroke.disabled ? colorToHex(stroke.color) : undefined,
        strokeWidth: stroke && !stroke.disabled ? getStrokeWidth(stroke) : undefined,
        lineStyle: stroke && !stroke.disabled ? getLineStyleName(stroke) : undefined,
        ...(line
          ? {
              from: line.pConnection?.id,
              to: line.qConnection?.id,
              route: line.lineType === "elbow" ? "elbow" : "straight",
              startHead: getHeadName(line.pHead),
              endHead: getHeadName(line.qHead),
              path: getRoundedPath(line),
            }
          : {}),
      };
    });
    return { total, nextOffset: offset + limit < total ? offset + limit : undefined, shapes };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Applies new shapes to the doc, and returns the update to send to the app.
 */
export async function addShapesToSheet(
  ydoc: Y.Doc,
  measureText: MeasureText,
  {
    shapes: shapeInputs = [],
    texts: textInputs = [],
    connectors: connectorInputs = [],
    groups: groupInputs = [],
  }: {
    shapes?: NewShapeInput[];
    texts?: NewTextInput[];
    connectors?: NewConnectorInput[];
    groups?: NewGroupInput[];
  },
): Promise<{
  update: Uint8Array;
  shapeIds: { [ref: string]: string };
  textBounds: { [ref: string]: Bounds };
  connectors: ConnectorSummary[];
}> {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const shapeComposite = shapeStore.shapeComposite;

    let findex = shapeStore.createLastIndex();
    function nextFindex(): string {
      const ret = findex;
      findex = generateKeyBetween(findex, null);
      return ret;
    }

    const shapeIds: { [ref: string]: string } = {};
    const targetMap = new Map<string, Shape>(shapeComposite.shapes.map((s) => [s.id, s]));
    const docs: { [id: string]: DocOutput } = {};

    function register(ref: string, shape: Shape) {
      if (targetMap.has(ref)) {
        throw new Error(`"ref" must be unique and differ from existing shape IDs: ${ref}`);
      }
      shapeIds[ref] = shape.id;
      targetMap.set(ref, shape);
    }

    const shapes = shapeInputs.map((input) => {
      const shape = createShapeFromInput(input, nextFindex());
      register(input.ref, shape);
      if (canHaveText(getCommonStruct, shape)) {
        const inline = getInlineAttributes(input);
        docs[shape.id] = createDoc(input.text ?? "", inline, { ...inline, ...getBlockAttributes(input) });
      }
      return shape;
    });

    const texts: Shape[] = [];
    for (const input of textInputs) {
      const [shape, doc] = await createText(input, measureText, input.ref, {
        findex: nextFindex(),
        p: { x: input.x, y: input.y },
        maxWidth: input.maxWidth,
      });
      register(input.ref, shape);
      docs[shape.id] = doc;
      texts.push(shape);
    }

    const connectableComposite = getNextShapeComposite(shapeComposite, { add: [...shapes, ...texts] });
    const connectors = connectorInputs.map((input) => {
      const src = { id: generateUuid(), findex: nextFindex() };
      const connector = createConnector(connectableComposite, input, src, (key) => targetMap.get(key));
      if (input.ref) register(input.ref, connector);
      return connector;
    });

    const { groups, parentIds } = createGroups(
      getNextShapeComposite(connectableComposite, { add: connectors }),
      groupInputs,
      (key) => targetMap.get(key),
      register,
    );
    const newShapes = [...shapes, ...texts, ...connectors, ...groups].map((s) =>
      parentIds[s.id] ? { ...s, parentId: parentIds[s.id] } : s,
    );
    const patchInfo = getPatchInfoByLayouts(shapeComposite, {
      add: newShapes,
      update: mapReduce(
        mapFilter(parentIds, (_, id) => !!shapeComposite.shapeMap[id]),
        (parentId) => ({ parentId }),
      ),
    });

    // Labels have to be placed after the paths of connectors are settled.
    const addedMap = new Map(patchInfo.add?.map((s) => [s.id, s]));
    const labels: TextShape[] = [];
    for (let i = 0; i < connectors.length; i++) {
      const line = addedMap.get(connectors[i].id) as LineShape;
      for (const input of connectorInputs[i].labels ?? []) {
        const [label, doc] = await createLabel(line, input, measureText, nextFindex());
        labels.push(label);
        docs[label.id] = doc;
      }
    }

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.addEntities([...(patchInfo.add ?? []), ...labels]);
      shapeStore.patchEntities(patchInfo.update ?? {});
      documentStore.patchDocs(docs);
    });

    const latest = shapeStore.shapeComposite;
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      shapeIds,
      textBounds: Object.fromEntries(
        textInputs.map(({ ref }) => [ref, getRoundedBounds(latest, latest.shapeMap[shapeIds[ref]])]),
      ),
      connectors: connectors.map((c) => getConnectorSummary(latest, c.id)),
    };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Applies updates to the doc, and returns the update to send to the app.
 * Returned bounds can differ from the input when layouts adjust shapes.
 */
export async function updateShapesInSheet(
  ydoc: Y.Doc,
  measureText: MeasureText,
  {
    shapes: shapeInputs = [],
    connectors: connectorInputs = [],
  }: { shapes?: ShapeUpdateInput[]; connectors?: ConnectorUpdateInput[] },
): Promise<{ update: Uint8Array; shapes: Pick<ShapeSummary, "id" | "bounds">[]; connectors: ConnectorSummary[] }> {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const original = shapeStore.shapeComposite;
    const docMap = documentStore.getDocMap();
    const ids = [...shapeInputs, ...connectorInputs].map((s) => s.id);
    if (new Set(ids).size !== ids.length) throw new Error("Each shape can be updated only once in a call.");
    ids.forEach((id) => assertEditable(original, id));

    const patch: { [id: string]: Partial<Shape> } = {};
    const docPatch: { [id: string]: DocDelta } = {};
    // Apply updates one by one because one can affect others. e.g. a group and its child.
    let current = original;
    function applyPatch(val: { [id: string]: Partial<Shape> }) {
      Object.entries(val).forEach(([id, v]) => {
        patch[id] = { ...patch[id], ...v };
      });
      current = getNextShapeComposite(original, { update: patch });
    }

    for (const input of shapeInputs) {
      const { id, maxWidth } = input;
      applyPatch({ [id]: getStylePatch(current.shapeMap[id], input) });

      if (maxWidth !== undefined) {
        if (!isTextShape(current.shapeMap[id])) throw new Error(`Only text shapes can have maxWidth: ${id}`);
        applyPatch({ [id]: { maxWidth } as Partial<TextShape> });
      }
      const delta = getTextPatch(current.shapeMap[id], docMap[id], input);
      if (delta) docPatch[id] = delta;
      if (delta || maxWidth !== undefined) {
        const doc = documentStore.patchDocDryRun(id, delta ?? []);
        applyPatch({ [id]: (await getPatchToFitText(current.shapeMap[id], doc, measureText)) ?? {} });
      }

      // This has to be the last because the position can change along with the size of the text.
      applyPatch(getTransformPatch(current, input));
    }
    connectorInputs.forEach((input) => {
      const line = current.shapeMap[input.id];
      if (!isLineShape(line)) throw new Error(`This shape isn't a connector: ${input.id}`);
      applyPatch({ [input.id]: getConnectorPatch(current, line, input) });
    });

    const layoutPatch = getPatchByLayouts(original, { update: patch });

    // Labels have to be placed after the paths of connectors are settled.
    const next = getNextShapeComposite(original, { update: layoutPatch });
    shapeInputs.forEach(({ id, x, y }) => {
      const label = original.shapeMap[id];
      if (x !== undefined || y !== undefined || !isLineLabelShape(original, label)) return;
      // The layout logic can slide edited labels when their connectors change as well.
      const { lineAttached } = label;
      const { p } = placeLabel(next.shapeMap[label.parentId] as LineShape, {
        ...(next.shapeMap[id] as TextShape),
        lineAttached,
      });
      layoutPatch[id] = { ...layoutPatch[id], p, lineAttached } as Partial<TextShape>;
    });
    const labels: TextShape[] = [];
    const deletedLabelIds: string[] = [];
    let findex: string | undefined;
    for (const input of connectorInputs) {
      if (!input.labels) continue;

      const currentLabels = getLabels(original, input.id);
      currentLabels.forEach(({ id }) => {
        assertEditable(original, id);
        if (ids.includes(id)) throw new Error(`This label is replaced by "labels" of its connector: ${id}`);
        deletedLabelIds.push(id);
      });
      for (const labelInput of input.labels) {
        findex = findex ? generateKeyBetween(findex, null) : shapeStore.createLastIndex();
        const [label, doc] = await createLabel(next.shapeMap[input.id] as LineShape, labelInput, measureText, findex);
        labels.push(label);
        docPatch[label.id] = doc;
      }
    }

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.patchEntities(layoutPatch);
      shapeStore.deleteEntities(deletedLabelIds);
      documentStore.deleteDocs(deletedLabelIds);
      shapeStore.addEntities(labels);
      documentStore.patchDocs(docPatch);
    });

    const latest = shapeStore.shapeComposite;
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      shapes: shapeInputs.map(({ id }) => ({ id, bounds: getRoundedBounds(latest, latest.shapeMap[id]) })),
      connectors: connectorInputs.map(({ id }) => getConnectorSummary(latest, id)),
    };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Deletes shapes from the doc, and returns the update to send to the app.
 * "deletedIds" includes shapes deleted along with the targets. e.g. children, groups getting empty.
 */
export function deleteShapesFromSheet(ydoc: Y.Doc, ids: string[]): { update: Uint8Array; deletedIds: string[] } {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const shapeComposite = shapeStore.shapeComposite;
    ids.forEach((id) => assertEditable(shapeComposite, id));

    const patchInfo = getPatchInfoByLayouts(shapeComposite, getEntityPatchByDelete(shapeComposite, ids));
    const deletedIds = Array.from(new Set(patchInfo.delete));
    deletedIds.forEach((id) => assertEditable(shapeComposite, id));

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.patchEntities(patchInfo.update ?? {});
      shapeStore.deleteEntities(deletedIds);
      documentStore.deleteDocs(deletedIds);
    });
    return { update: Y.encodeStateAsUpdate(ydoc, stateVector), deletedIds };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

export function hasAnyShape(ydoc: Y.Doc, ids: string[]): boolean {
  const shapeStore = newShapeStore({ ydoc });
  const shapeMap = shapeStore.getEntityMap();
  shapeStore.dispose();
  return ids.some((id) => !!shapeMap[id]);
}

/**
 * Returns true when "ydoc" has all changes made in "editedDoc" by its own.
 * This can't detect changes consisting only of deletions.
 */
export function hasChangesOf(ydoc: Y.Doc, editedDoc: Y.Doc): boolean {
  const getClock = (doc: Y.Doc) => Y.decodeStateVector(Y.encodeStateVector(doc)).get(editedDoc.clientID) ?? 0;
  return getClock(ydoc) >= getClock(editedDoc);
}

function assertEditable(shapeComposite: ShapeComposite, id: string) {
  const shape = shapeComposite.shapeMap[id];
  if (!shape) throw new Error(`Shape not found: ${id}`);

  const path = [...shapeComposite.getBranchPathTo(id), id];
  if (path.some((p) => shapeComposite.shapeMap[p]?.locked)) throw new Error(`The user locked this shape: ${id}`);
}

function getTransformPatch(
  shapeComposite: ShapeComposite,
  { id, x, y, width, height }: ShapeUpdateInput,
): { [id: string]: Partial<Shape> } {
  const shape = shapeComposite.shapeMap[id];
  if ([x, y, width, height].every((v) => v === undefined)) return {};

  if (isLineShape(shape)) {
    throw new Error(
      `Lines can't be moved or resized. Update connected shapes, or from, to and points of the connector instead: ${id}`,
    );
  }

  const src = shapeComposite.getWrapperRect(shape);
  const next = { x: x ?? src.x, y: y ?? src.y, width: width ?? src.width, height: height ?? src.height };
  const resized = next.width !== src.width || next.height !== src.height;
  if (resized) {
    if (shape.rotation) throw new Error(`Rotated shapes can't be resized: ${id}`);
    if (shouldResizeOnTextEdit(getCommonStruct, shape)) {
      throw new Error(
        `The size of this shape depends on its text${isTextShape(shape) ? ". Use maxWidth or fontSize" : ""}: ${id}`,
      );
    }
    if (src.width <= 0 || src.height <= 0) throw new Error(`This shape can't be resized: ${id}`);
  }

  return resizeShapeTrees(
    shapeComposite,
    [id],
    multiAffines([
      [1, 0, 0, 1, next.x, next.y],
      [resized ? next.width / src.width : 1, 0, 0, resized ? next.height / src.height : 1, 0, 0],
      [1, 0, 0, 1, -src.x, -src.y],
    ]),
  );
}

function getStylePatch(shape: Shape, input: Pick<ShapeUpdateInput, "fill" | keyof StrokeInput>): Partial<Shape> {
  const stroke = getStrokePatch(input);
  return updateCommonStyle(getCommonStruct, shape, {
    ...(input.fill ? { fill: parsePaint(input.fill) } : {}),
    ...(stroke ? { stroke } : {}),
  });
}

/**
 * Returns undefined when the input has nothing to do with the text.
 */
function getTextPatch(
  shape: Shape,
  doc: DocOutput = [],
  input: Pick<ShapeUpdateInput, "text" | keyof TextStyleInput>,
): DocDelta | undefined {
  const inline = getInlineAttributes(input);
  const block = getBlockAttributes(input);
  if (input.text === undefined && Object.keys({ ...inline, ...block }).length === 0) return;
  if (!canHaveText(getCommonStruct, shape)) throw new Error(`This shape can't have text: ${shape.id}`);

  if (input.text === undefined && doc.length > 0) {
    return doc.flatMap((d) =>
      d.insert
        .split(/(\n)/)
        .filter((s) => s)
        .map((s) => ({ retain: s.length, attributes: s === "\n" ? { ...inline, ...block } : inline })),
    );
  }

  const text = input.text ?? "";
  if (isTextShape(shape)) assertTextShapeContent(text, shape.id);
  // Inherit the style of the beginning of current text.
  const inserts = createDoc(
    text,
    { ...findTextAttributes(doc), ...inline },
    { ...doc.at(-1)?.attributes, ...inline, ...block },
  );
  const length = doc.reduce((n, d) => n + d.insert.length, 0);
  return length > 0 ? [...inserts, { delete: length }] : inserts;
}

/**
 * Some shapes such as text shapes derive their sizes from their text.
 */
async function getPatchToFitText(
  shape: Shape,
  doc: DocOutput,
  measureText: MeasureText,
): Promise<Partial<Shape> | undefined> {
  const info = shouldResizeOnTextEdit(getCommonStruct, shape);
  if (!info?.maxWidth) return;
  return resizeOnTextEdit(getCommonStruct, shape, await measureText(doc, info.maxWidth));
}

function assertTextShapeContent(text: string, key: string) {
  // The app deletes text shapes when their text gets empty.
  if (!text.trim()) throw new Error(`Text shapes can't be empty: ${key}`);
}

function getInlineAttributes({ fontSize, bold, textColor }: TextStyleInput): DocAttributes {
  const ret: DocAttributes = {};
  if (fontSize !== undefined) ret.size = fontSize;
  // Attributes are removed by "null".
  if (bold !== undefined) ret.bold = bold || null;
  if (textColor) ret.color = rednerRGBA(hexToColor(textColor));
  return ret;
}

function getBlockAttributes({ textAlign, textVerticalAlign }: TextStyleInput): DocAttributes {
  return {
    ...(textAlign ? { align: textAlign } : {}),
    ...(textVerticalAlign ? { direction: textVerticalAlign } : {}),
  };
}

function getRoundedBounds(shapeComposite: ShapeComposite, shape: Shape): Bounds {
  const rect = shapeComposite.getWrapperRect(shape);
  return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) };
}

function getRoundedPath(line: LineShape): IVec2[] {
  return getLinePath(line)
    .map((p) => ({ x: round(p.x), y: round(p.y) }))
    .filter((p, i, list) => i === 0 || !isSame(p, list[i - 1]));
}

function getLabels(shapeComposite: ShapeComposite, lineId: string): Shape[] {
  return shapeComposite.shapes.filter((s) => s.parentId === lineId && isLineLabelShape(shapeComposite, s));
}

function getConnectorSummary(shapeComposite: ShapeComposite, id: string): ConnectorSummary {
  const labels = getLabels(shapeComposite, id);
  return {
    id,
    path: getRoundedPath(shapeComposite.shapeMap[id] as LineShape),
    labels:
      labels.length > 0 ? labels.map((s) => ({ id: s.id, bounds: getRoundedBounds(shapeComposite, s) })) : undefined,
  };
}

function createShapeFromInput(input: NewShapeInput, findex: string): Shape {
  const { type, width, height } = input;
  const base = {
    id: generateUuid(),
    findex,
    p: { x: input.x, y: input.y },
    fill: input.fill ? createFillStyle(parsePaint(input.fill)) : undefined,
    stroke: createStrokeStyle(getStrokePatch(input)),
  };
  switch (type) {
    case "ellipse":
      return createShape<EllipseShape>(getCommonStruct, type, { ...base, rx: width / 2, ry: height / 2 });
    case "capsule": {
      // Round both ends. Only the right one is round by default.
      const rate = Math.min(height / width, 1) / 2;
      const [c0, c1] = [rate, 1 - rate].map((x) => ({ x, y: 0.5 }));
      return createShape<CapsuleShape>(getCommonStruct, type, { ...base, width, height, c0, c1 });
    }
    case "rounded_rectangle": {
      // The default radius is too large for small shapes.
      const r = Math.min(10, Math.min(width, height) / 4);
      return createShape<RoundedRectangleShape>(getCommonStruct, type, { ...base, width, height, rx: r, ry: r });
    }
    default:
      return createShape<RectangleShape>(getCommonStruct, type, { ...base, width, height });
  }
}

async function createText(
  input: TextStyleInput & { text: string },
  measureText: MeasureText,
  key: string,
  src: Partial<TextShape>,
): Promise<[TextShape, DocOutput]> {
  assertTextShapeContent(input.text, key);
  const inline = getInlineAttributes(input);
  const doc = createDoc(input.text, inline, { ...inline, align: "left", ...getBlockAttributes(input) });
  const shape = createShape<TextShape>(getCommonStruct, "text", { id: generateUuid(), ...src });
  return [{ ...shape, ...(await getPatchToFitText(shape, doc, measureText)) }, doc];
}

async function createLabel(
  line: LineShape,
  input: LabelInput,
  measureText: MeasureText,
  findex: string,
): Promise<[TextShape, DocOutput]> {
  const src = { ...getLabelAttributes(line, input.position, input.placement), findex };
  const [label, doc] = await createText({ textAlign: "center", ...input }, measureText, input.text, src);
  return [placeLabel(line, label), doc];
}

/**
 * Groups can contain preceding ones.
 */
function createGroups(
  shapeComposite: ShapeComposite,
  inputs: NewGroupInput[],
  resolveTarget: (key: string) => Shape | undefined,
  register: (ref: string, group: Shape) => void,
): { groups: Shape[]; parentIds: { [id: string]: string } } {
  const groups: Shape[] = [];
  const parentIds: { [id: string]: string } = {};
  let current = shapeComposite;

  inputs.forEach(({ ref, members }) => {
    const targets = members.map((key) => {
      const target = resolveTarget(key);
      if (!target) throw new Error(`Group member not found: ${key}`);
      // New shapes can't be locked.
      assertEditable(current, target.id);
      return current.shapeMap[target.id];
    });
    const targetIds = Array.from(new Set(targets.map((s) => s.id)));
    if (targets.some((s) => s.parentId !== targets[0].parentId) || !canGroupShapes(current, targetIds)) {
      throw new Error(`Groups need two or more shapes, and each shape can belong to only one group: ${ref}`);
    }

    const parentId = targets[0].parentId;
    const group = createShape(getCommonStruct, "group", {
      id: generateUuid(),
      parentId,
      // Adopt the backmost one, so that a filled member doesn't cover shapes that were in front of it.
      // The members no longer use this among the siblings of the group.
      findex: targets.reduce((a, b) => (a.findex < b.findex ? a : b)).findex,
    });
    register(ref, group);
    groups.push(group);
    if (parentId) parentIds[group.id] = parentId;
    targetIds.forEach((id) => (parentIds[id] = group.id));
    current = getNextShapeComposite(current, {
      add: [group],
      update: Object.fromEntries(targetIds.map((id) => [id, { parentId: group.id }])),
    });
  });

  return { groups, parentIds };
}

function createDoc(text: string, inline: DocAttributes, linebreak: DocAttributes): DocOutput {
  const linebreaks = getInitialOutput(linebreak);
  const attributes = Object.keys(inline).length > 0 ? inline : undefined;
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap((line) => (line ? [{ insert: line, attributes }, ...linebreaks] : linebreaks));
}

function findTextAttributes(doc?: DocOutput): DocAttributes | undefined {
  return doc?.find((d) => d.insert.trim())?.attributes;
}

function getPlainText(doc?: DocOutput): string {
  return (doc ?? [])
    .map((d) => d.insert)
    .join("")
    .trim();
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
