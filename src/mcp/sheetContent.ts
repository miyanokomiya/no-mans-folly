import * as Y from "yjs";
import type { ConnectionPoint, FillStyle, Shape, StrokeStyle } from "../models";
import type { DocOutput } from "../models/document";
import { getPatchInfoByLayouts } from "../composables/shapeLayoutHandler";
import { canHaveText, createShape, getCommonStruct } from "../shapes";
import type { EllipseShape } from "../shapes/ellipse";
import { isLineShape, type LineShape } from "../shapes/line";
import type { RectangleShape } from "../shapes/rectangle";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { colorToHex, hexToColor } from "../utils/color";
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

export type NewShapeInput = {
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

export type NewConnectorInput = {
  from: string;
  to: string;
  route?: "straight" | "elbow";
  startHead?: keyof typeof CONNECTOR_HEADS;
  endHead?: keyof typeof CONNECTOR_HEADS;
  stroke?: string;
};

export type ShapeSummary = {
  id: string;
  type: string;
  bounds: { x: number; y: number; width: number; height: number };
  rotation?: number;
  parentId?: string;
  text?: string;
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
      const rect = shapeComposite.getWrapperRect(s);
      const { fill, stroke } = s as { fill?: FillStyle; stroke?: StrokeStyle };
      const line = isLineShape(s) ? s : undefined;
      // Undefined properties are omitted when this is converted to JSON.
      return {
        id: s.id,
        type: s.type,
        bounds: { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) },
        rotation: s.rotation ? round(s.rotation) : undefined,
        parentId: s.parentId,
        text: getPlainText(docMap[s.id]) || undefined,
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
export function addShapesToSheet(
  ydoc: Y.Doc,
  shapeInputs: NewShapeInput[],
  connectorInputs: NewConnectorInput[],
): { update: Uint8Array; shapeIds: { [ref: string]: string }; connectorIds: string[] } {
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

    const shapes = shapeInputs.map((input) => {
      if (targetMap.has(input.ref)) {
        throw new Error(`"ref" must be unique and differ from existing shape IDs: ${input.ref}`);
      }
      const shape = createShapeFromInput(input, nextFindex());
      shapeIds[input.ref] = shape.id;
      targetMap.set(input.ref, shape);
      if (canHaveText(getCommonStruct, shape)) {
        docs[shape.id] = createDoc(input.text ?? "");
      }
      return shape;
    });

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

    const patchInfo = getPatchInfoByLayouts(shapeComposite, { add: [...shapes, ...connectors] });

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.addEntities(patchInfo.add ?? []);
      shapeStore.patchEntities(patchInfo.update ?? {});
      documentStore.patchDocs(docs);
    });

    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      shapeIds,
      connectorIds: connectors.map((c) => c.id),
    };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

export function hasAllShapes(ydoc: Y.Doc, ids: string[]): boolean {
  const shapeStore = newShapeStore({ ydoc });
  const shapeMap = shapeStore.getEntityMap();
  shapeStore.dispose();
  return ids.every((id) => !!shapeMap[id]);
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
  const startHead = CONNECTOR_HEADS[input.startHead ?? "none"];
  const endHead = CONNECTOR_HEADS[input.endHead ?? "arrow"];
  // "p" and "q" are derived from "optimized" connections by the layout logic.
  return createShape<LineShape>(getCommonStruct, "line", {
    id: generateUuid(),
    findex,
    lineType: input.route === "elbow" ? "elbow" : undefined,
    pConnection: createOptimizedConnection(from.id),
    qConnection: createOptimizedConnection(to.id),
    pHead: startHead ? { type: startHead } : undefined,
    qHead: endHead ? { type: endHead } : undefined,
    stroke: input.stroke ? createStrokeStyle({ width: 2, lineCap: "round", ...parsePaint(input.stroke) }) : undefined,
  });
}

function createOptimizedConnection(id: string): ConnectionPoint {
  return { id, rate: { x: 0.5, y: 0.5 }, optimized: true };
}

function parsePaint(src: string): Partial<FillStyle & StrokeStyle> {
  return src === "none" ? { disabled: true } : { color: hexToColor(src) };
}

function createDoc(text: string): DocOutput {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap((line) => (line ? [{ insert: line }, ...getInitialOutput()] : getInitialOutput()));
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
