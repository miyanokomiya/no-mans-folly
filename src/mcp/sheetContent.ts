import { multiAffines } from "okageo";
import * as Y from "yjs";
import type { ConnectionPoint, FillStyle, LineHead, Shape, Size, StrokeStyle } from "../models";
import type { DocAttributes, DocDelta, DocOutput } from "../models/document";
import { getNextShapeComposite, type ShapeComposite } from "../composables/shapeComposite";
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
import { isLineShape, type LineShape } from "../shapes/line";
import type { RectangleShape } from "../shapes/rectangle";
import { isTextShape, type TextShape } from "../shapes/text";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { colorToHex, hexToColor, rednerRGBA } from "../utils/color";
import { createFillStyle } from "../utils/fillStyle";
import { generateKeyBetween } from "../utils/findex";
import { generateUuid } from "../utils/random";
import { createStrokeStyle } from "../utils/strokeStyle";
import { getInitialOutput } from "../utils/texts/textEditor";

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

export const CONNECTOR_HEADS = {
  none: undefined,
  arrow: "closed_filled",
  open_arrow: "open",
  dot: "dot_filled",
  diamond: "diamond_filled",
} as const;

/**
 * Returns the size of the text wrapped at "maxWidth".
 */
export type MeasureText = (doc: DocOutput, maxWidth: number) => Promise<Size>;

export type TextStyleInput = {
  fontSize?: number;
  bold?: boolean;
  textColor?: string;
  textAlign?: "left" | "center" | "right";
};

export type NewShapeInput = TextStyleInput & {
  ref: string;
  type: (typeof ADDABLE_SHAPE_TYPES)[number];
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  fill?: string;
  stroke?: string;
};

export type NewTextInput = TextStyleInput & {
  ref: string;
  x: number;
  y: number;
  maxWidth?: number;
  text: string;
};

export type NewConnectorInput = {
  from: string;
  to: string;
  route?: "straight" | "elbow";
  startHead?: keyof typeof CONNECTOR_HEADS;
  endHead?: keyof typeof CONNECTOR_HEADS;
  stroke?: string;
};

export type ShapeUpdateInput = TextStyleInput & {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  maxWidth?: number;
  text?: string;
  fill?: string;
  stroke?: string;
};

export type ConnectorUpdateInput = Partial<NewConnectorInput> & { id: string };

export type ShapeSummary = {
  id: string;
  type: string;
  bounds: { x: number; y: number; width: number; height: number };
  rotation?: number;
  locked?: boolean;
  parentId?: string;
  maxWidth?: number;
  text?: string;
  fontSize?: number;
  fill?: string;
  stroke?: string;
  from?: string;
  to?: string;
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
    const shapes = shapeComposite.shapes.slice(offset, offset + limit).map<ShapeSummary>((s) => {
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
        from: line?.pConnection?.id,
        to: line?.qConnection?.id,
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
  }: { shapes?: NewShapeInput[]; texts?: NewTextInput[]; connectors?: NewConnectorInput[] },
): Promise<{
  update: Uint8Array;
  shapeIds: { [ref: string]: string };
  textBounds: { [ref: string]: ShapeSummary["bounds"] };
  connectorIds: string[];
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
      assertTextShapeContent(input.text, input.ref);
      const inline = getInlineAttributes(input);
      const doc = createDoc(input.text, inline, {
        ...inline,
        align: "left",
        ...getBlockAttributes(input),
      });
      const src = createShape<TextShape>(getCommonStruct, "text", {
        id: generateUuid(),
        findex: nextFindex(),
        p: { x: input.x, y: input.y },
        maxWidth: input.maxWidth,
      });
      const shape = { ...src, ...(await getPatchToFitText(src, doc, measureText)) };
      register(input.ref, shape);
      docs[shape.id] = doc;
      texts.push(shape);
    }

    const connectors = connectorInputs.map((input) => {
      const [from, to] = [input.from, input.to].map((key) => {
        const target = targetMap.get(key);
        if (!target) throw new Error(`Connector target not found: ${key}`);
        if (isLineShape(target)) throw new Error(`Connectors can't be connected to lines: ${key}`);
        return target;
      });
      if (from.id === to.id) throw new Error(`Connector must connect two different shapes: ${input.from}`);
      return createConnector(input, from, to, nextFindex());
    });

    const patchInfo = getPatchInfoByLayouts(shapeComposite, { add: [...shapes, ...texts, ...connectors] });

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.addEntities(patchInfo.add ?? []);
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
      connectorIds: connectors.map((c) => c.id),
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
): Promise<{ update: Uint8Array; shapes: Pick<ShapeSummary, "id" | "bounds">[] }> {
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
      applyPatch({ [input.id]: getConnectorPatch(current, input) });
    });

    const layoutPatch = getPatchByLayouts(original, { update: patch });
    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.patchEntities(layoutPatch);
      documentStore.patchDocs(docPatch);
    });

    const latest = shapeStore.shapeComposite;
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      shapes: ids.map((id) => ({ id, bounds: getRoundedBounds(latest, latest.shapeMap[id]) })),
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
    throw new Error(`Lines can't be moved or resized. Update connected shapes instead: ${id}`);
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

function getStylePatch(shape: Shape, { fill, stroke }: Pick<ShapeUpdateInput, "fill" | "stroke">): Partial<Shape> {
  return updateCommonStyle(getCommonStruct, shape, {
    ...(fill ? { fill: { disabled: undefined, ...parsePaint(fill) } } : {}),
    ...(stroke ? { stroke: { disabled: undefined, ...parsePaint(stroke) } } : {}),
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

function getBlockAttributes({ textAlign }: TextStyleInput): DocAttributes {
  return textAlign ? { align: textAlign } : {};
}

function getConnectorPatch(shapeComposite: ShapeComposite, input: ConnectorUpdateInput): Partial<LineShape> {
  const line = shapeComposite.shapeMap[input.id];
  if (!isLineShape(line)) throw new Error(`This shape isn't a connector: ${input.id}`);

  const ret: Partial<LineShape> = { ...getStylePatch(line, { stroke: input.stroke }) };
  if (input.from) ret.pConnection = createOptimizedConnection(input.from);
  if (input.to) ret.qConnection = createOptimizedConnection(input.to);
  [input.from, input.to].forEach((id) => {
    if (!id) return;
    const target = shapeComposite.shapeMap[id];
    if (!target) throw new Error(`Connector target not found: ${id}`);
    if (isLineShape(target)) throw new Error(`Connectors can't be connected to lines: ${id}`);
  });
  const next = { ...line, ...ret };
  if ((input.from || input.to) && next.pConnection?.id === next.qConnection?.id) {
    throw new Error(`Connector must connect two different shapes: ${input.id}`);
  }

  if (input.route && (input.route === "elbow") !== (line.lineType === "elbow")) {
    ret.lineType = input.route === "elbow" ? "elbow" : undefined;
    // Inner vertices depend on the line type.
    ret.body = undefined;
    ret.curves = undefined;
  }
  if (input.startHead) ret.pHead = createHead(input.startHead);
  if (input.endHead) ret.qHead = createHead(input.endHead);
  return ret;
}

function createHead(head: keyof typeof CONNECTOR_HEADS): LineHead | undefined {
  const type = CONNECTOR_HEADS[head];
  return type ? { type } : undefined;
}

function getRoundedBounds(shapeComposite: ShapeComposite, shape: Shape): ShapeSummary["bounds"] {
  const rect = shapeComposite.getWrapperRect(shape);
  return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) };
}

function createShapeFromInput(input: NewShapeInput, findex: string): Shape {
  const base = {
    id: generateUuid(),
    findex,
    p: { x: input.x, y: input.y },
    fill: input.fill ? createFillStyle(parsePaint(input.fill)) : undefined,
    stroke: input.stroke ? createStrokeStyle(parsePaint(input.stroke)) : undefined,
  };
  if (input.type === "ellipse") {
    return createShape<EllipseShape>(getCommonStruct, input.type, {
      ...base,
      rx: input.width / 2,
      ry: input.height / 2,
    });
  }
  return createShape<RectangleShape>(getCommonStruct, input.type, {
    ...base,
    width: input.width,
    height: input.height,
  });
}

function createConnector(input: NewConnectorInput, from: Shape, to: Shape, findex: string): LineShape {
  // "p" and "q" are derived from "optimized" connections by the layout logic.
  return createShape<LineShape>(getCommonStruct, "line", {
    id: generateUuid(),
    findex,
    lineType: input.route === "elbow" ? "elbow" : undefined,
    pConnection: createOptimizedConnection(from.id),
    qConnection: createOptimizedConnection(to.id),
    pHead: createHead(input.startHead ?? "none"),
    qHead: createHead(input.endHead ?? "arrow"),
    stroke: input.stroke ? createStrokeStyle({ width: 2, lineCap: "round", ...parsePaint(input.stroke) }) : undefined,
  });
}

function createOptimizedConnection(id: string): ConnectionPoint {
  return { id, rate: { x: 0.5, y: 0.5 }, optimized: true };
}

function parsePaint(src: string): Partial<FillStyle & StrokeStyle> {
  return src === "none" ? { disabled: true } : { color: hexToColor(src) };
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
