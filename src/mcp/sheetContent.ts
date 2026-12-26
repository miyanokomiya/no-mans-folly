import { type IVec2, isSame, multiAffines } from "okageo";
import * as Y from "yjs";
import type { EntityPatchInfo, FillStyle, Shape, Size, StrokeStyle } from "../models";
import type { DocDelta, DocOutput } from "../models/document";
import { canGroupShapes, getNextShapeComposite, type ShapeComposite } from "../composables/shapeComposite";
import { getTreeBranchIds, isValidTreeNode } from "../composables/shapeHandlers/treeHandler";
import { getEntityPatchByDelete, getPatchAfterLayouts, getPatchInfoByLayouts } from "../composables/shapeLayoutHandler";
import { resizeShapeTrees } from "../composables/shapeResizing";
import {
  canHaveText,
  createShape,
  getCommonStruct,
  getTextRangeRect,
  shouldResizeOnTextEdit,
  updateCommonStyle,
} from "../shapes";
import { isAlignBoxShape } from "../shapes/align/alignBox";
import type { EllipseShape } from "../shapes/ellipse";
import { getLinePath, isLineShape, type LineShape } from "../shapes/line";
import type { CapsuleShape } from "../shapes/polygons/capsule";
import type { RoundedRectangleShape } from "../shapes/polygons/roundedRectangle";
import type { RectangleShape } from "../shapes/rectangle";
import { isBoardRootShape } from "../shapes/board/boardRoot";
import { isTableShape, type TableShape } from "../shapes/table/table";
import { isTextShape, type TextShape } from "../shapes/text";
import { isTreeShapeBase } from "../shapes/tree/core";
import { isTreeNodeShape } from "../shapes/tree/treeNode";
import { isLineLabelShape } from "../shapes/utils/lineLabel";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { colorToHex } from "../utils/color";
import { createFillStyle } from "../utils/fillStyle";
import { generateKeyBetween, generateKeyBetweenAllowSame } from "../utils/findex";
import { generateUuid } from "../utils/random";
import { mapFilter, mapReduce, patchPipe } from "../utils/commons";
import { createStrokeStyle, getStrokeWidth } from "../utils/strokeStyle";
import { flatTree } from "../utils/tree";
import {
  type BoardCardSummary,
  type BoardUpdateInput,
  createBoard,
  getBoardUpdateInfo,
  isPlacedByBoard,
  type NewBoardInput,
  summarizeBoardCard,
} from "./board";
import {
  type ConnectorInput,
  createConnector,
  getConnectorPatch,
  getHeadName,
  getLabelAttributes,
  getPatchToAvoidIconLabels,
  type LabelPlacement,
  placeLabel,
} from "./connector";
import {
  createIcon,
  getIconUnit,
  getLabeledIcon,
  getPatchToTransformLabeledIcon,
  isIconShape,
  type NewIconInput,
} from "./icon";
import {
  createLayout,
  getLayoutPatch,
  getPatchToJoinLayout,
  isLayoutMember,
  type LayoutSummary,
  type LayoutUpdateInput,
  type NewLayoutInput,
  summarizeLayout,
} from "./layout";
import { getLineStyleName, getStrokePatch, type LineStyleName, parsePaint, type StrokeInput } from "./style";
import {
  assertTextShapeContent,
  createDoc,
  getBlockAttributes,
  getInlineAttributes,
  getPatchToFitText,
  getPlainText,
  getTextPatch,
  type MeasureText,
  summarizeTextStyle,
  type TextInput,
  type TextPart,
  type TextPartStyleInput,
  type TextStyleInput,
} from "./text";
import {
  getAffineToResizeFromCenter,
  getSizeToFitText,
  getTextIssue,
  hasFixedTextArea,
  type TextIssue,
} from "./textFit";
import {
  createOuterCells,
  createTable,
  getPatchInfoToRestoreRowConnections,
  getRowConnections,
  getTableRowOf,
  getTableUpdateInfo,
  isPlainCell,
  type NewTableInput,
  summarizeTable,
  type TableSummary,
  type TableUpdateInput,
} from "./table";
import { getTreeDirectionName, newTreeBuilder, type NewTreeNodeInput, type TreeDirectionName } from "./tree";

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

export type NewShapeInput = TextStyleInput &
  StrokeInput & {
    ref: string;
    type: (typeof ADDABLE_SHAPE_TYPES)[number];
    /** The position can be omitted when a layout places the shape. */
    x?: number;
    y?: number;
    width: number;
    height: number;
    text?: TextInput;
    fitText?: boolean;
    fill?: string;
  };

export type NewTextInput = TextStyleInput & {
  ref: string;
  x?: number;
  y?: number;
  maxWidth?: number;
  text: TextInput;
};

export type LabelInput = TextStyleInput & {
  text: TextInput;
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

export type LayoutAdditionInput = {
  id: string;
  members: string[];
  before?: string;
};

export type ShapeUpdateInput = TextStyleInput &
  StrokeInput & {
    id: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    maxWidth?: number;
    text?: TextInput;
    fitText?: boolean;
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
  textParts?: TextPart[];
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
  fromRow?: number;
  toRow?: number;
  layout?: LayoutSummary;
  treeParentId?: string;
  treeDirection?: TreeDirectionName;
  textIssue?: TextIssue;
  /** Only for icons. This has to be converted to the name for clients. */
  assetId?: string;
} & TextPartStyleInput &
  BoardCardSummary &
  Partial<TableSummary>;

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
    // Children are rendered along with their parent.
    const sorted = flatTree(shapeComposite.mergedShapeTree)
      .map((t) => shapeComposite.shapeMap[t.id])
      .filter((s) => !isPlainCell(shapeComposite, s));
    const total = sorted.length;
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
        assetId: isIconShape(s) ? s.assetId : undefined,
        text: getPlainText(docMap[s.id]) || undefined,
        ...summarizeTextStyle(docMap[s.id]),
        fill: fill && !fill.disabled ? colorToHex(fill.color) : undefined,
        stroke: stroke && !stroke.disabled ? colorToHex(stroke.color) : undefined,
        strokeWidth: stroke && !stroke.disabled ? getStrokeWidth(stroke) : undefined,
        lineStyle: stroke && !stroke.disabled ? getLineStyleName(stroke) : undefined,
        ...(line
          ? {
              ...getConnectedTargets(shapeComposite, line),
              route: line.lineType === "elbow" ? "elbow" : "straight",
              startHead: getHeadName(line.pHead),
              endHead: getHeadName(line.qHead),
              path: getRoundedPath(line),
            }
          : {}),
        ...(isAlignBoxShape(s) ? { layout: summarizeLayout(s) } : {}),
        ...(isTreeNodeShape(s) ? { treeParentId: s.treeParentId, treeDirection: getTreeDirectionName(s) } : {}),
        ...(isTableShape(s) ? summarizeTable(shapeComposite, s, docMap) : {}),
        ...summarizeBoardCard(shapeComposite, s),
      };
    });
    return { total, nextOffset: offset + limit < total ? offset + limit : undefined, shapes };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Reports labels not fitting their shapes as well.
 */
export async function summarizeSheetWithTextIssues(
  ydoc: Y.Doc,
  measureText: MeasureText,
  offset: number,
  limit: number,
): Promise<ReturnType<typeof summarizeSheet> & { note?: string }> {
  const summary = summarizeSheet(ydoc, offset, limit);
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const ids = summary.shapes.map((s) => s.id);
    const issues = await getTextIssues(shapeStore.shapeComposite, documentStore.getDocMap(), measureText, ids);
    return { ...summary, shapes: summary.shapes.map((s) => ({ ...s, textIssue: issues.get(s.id) })) };
  } catch (e: any) {
    // Reading the sheet is still helpful without measuring labels.
    return { ...summary, note: `Couldn't check whether labels fit their shapes: ${e?.message}` };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

async function getTextIssues(
  shapeComposite: ShapeComposite,
  docMap: { [id: string]: DocOutput },
  measureText: MeasureText,
  ids: string[],
): Promise<Map<string, TextIssue>> {
  const ret = new Map<string, TextIssue>();
  await Promise.all(
    ids.map(async (id) => {
      const shape = shapeComposite.shapeMap[id];
      if (!hasFixedTextArea(shapeComposite, shape)) return;
      const issue = await getTextIssue(shape, docMap[id], measureText);
      if (!issue) return;
      const { problems, suggestedBounds } = issue;
      ret.set(id, { problems, suggestedBounds: suggestedBounds && roundBounds(suggestedBounds) });
    }),
  );
  return ret;
}

function getConnectedTargets(
  shapeComposite: ShapeComposite,
  line: LineShape,
): Pick<ShapeSummary, "from" | "fromRow" | "to" | "toRow"> {
  const [from, to] = [line.pConnection, line.qConnection].map((c) => {
    const target = c && shapeComposite.shapeMap[c.id];
    const tableRow = target && isPlainCell(shapeComposite, target) && getTableRowOf(shapeComposite, target);
    if (tableRow) return { id: tableRow[0].id, row: tableRow[1] };
    // Connectors can be attached to the label of the icon.
    const icon = target && getLabeledIcon(shapeComposite, target.id);
    return { id: icon ? icon.image.id : c?.id, row: undefined };
  });
  return { from: from.id, fromRow: from.row, to: to.id, toRow: to.row };
}

/**
 * Applies new shapes to the doc, and returns the update to send to the app.
 */
export async function addShapesToSheet(
  ydoc: Y.Doc,
  measureText: MeasureText,
  {
    shapes: shapeInputs = [],
    tables: tableInputs = [],
    texts: textInputs = [],
    icons: iconInputs = [],
    treeNodes: treeNodeInputs = [],
    boards: boardInputs = [],
    connectors: connectorInputs = [],
    groups: groupInputs = [],
    layouts: layoutInputs = [],
    addToLayouts: layoutAdditionInputs = [],
  }: {
    shapes?: NewShapeInput[];
    tables?: NewTableInput[];
    texts?: NewTextInput[];
    icons?: NewIconInput[];
    treeNodes?: NewTreeNodeInput[];
    boards?: NewBoardInput[];
    connectors?: NewConnectorInput[];
    groups?: NewGroupInput[];
    layouts?: NewLayoutInput[];
    addToLayouts?: LayoutAdditionInput[];
  },
): Promise<{
  update: Uint8Array;
  shapeIds: { [ref: string]: string };
  tableBounds: { [ref: string]: Bounds };
  textBounds: { [ref: string]: Bounds };
  /** Bounds of icons including their label */
  iconBounds?: { [ref: string]: Bounds };
  /** Bounds of boards, and their columns, lanes and cards */
  boardBounds?: { [ref: string]: Bounds };
  /** Bounds of shapes grown by "fitText" */
  fittedBounds?: { [ref: string]: Bounds };
  /** Bounds of new shapes placed by layouts and trees */
  layoutBounds?: { [ref: string]: Bounds };
  /** Bounds of existing shapes moved by layouts and trees */
  movedBounds?: { [id: string]: Bounds };
  textIssues?: ({ ref: string } & TextIssue)[];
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

    const fittedInputs: NewShapeInput[] = [];
    const shapes = await Promise.all(
      shapeInputs
        .map<[NewShapeInput, string]>((input) => [input, nextFindex()])
        .map(async ([input, shapeFindex]) => {
          const shape = createShapeFromInput(input, shapeFindex);
          if (!canHaveText(getCommonStruct, shape)) return shape;

          const inline = getInlineAttributes(input);
          docs[shape.id] = createDoc(input.text ?? "", inline, getBlockAttributes(input));
          if (!input.fitText) return shape;

          const resize = ({ width, height }: Size) => {
            const x = (input.x ?? 0) - (width - input.width) / 2;
            const y = (input.y ?? 0) - (height - input.height) / 2;
            return { ...createShapeFromInput({ ...input, x, y, width, height }, shapeFindex), id: shape.id };
          };
          const size = await getSizeToFitText(shape, docs[shape.id], measureText, resize);
          if (!size) return shape;
          fittedInputs.push(input);
          return resize(size);
        }),
    );
    shapes.forEach((shape, i) => register(shapeInputs[i].ref, shape));

    const tables: Shape[] = [];
    for (const input of tableInputs) {
      const { table, cells, docs: cellDocs } = await createTable(input, nextFindex(), nextFindex, measureText);
      register(input.ref, table);
      Object.assign(docs, cellDocs);
      tables.push(table, ...cells);
    }

    const texts: Shape[] = [];
    for (const input of textInputs) {
      const [shape, doc] = await createText(input, measureText, input.ref, {
        findex: nextFindex(),
        p: { x: input.x ?? 0, y: input.y ?? 0 },
        maxWidth: input.maxWidth,
      });
      register(input.ref, shape);
      docs[shape.id] = doc;
      texts.push(shape);
    }

    const icons: Shape[] = [];
    for (const input of iconInputs) {
      const icon = await createIcon(input, nextFindex, measureText);
      register(input.ref, icon.image);
      Object.assign(docs, icon.docs);
      icons.push(...icon.shapes);
    }

    const treeBuilder = newTreeBuilder(shapeComposite.shapes, measureText);
    const treeNodes: Shape[] = [];
    for (const input of treeNodeInputs) {
      const parent = input.parent === undefined ? undefined : targetMap.get(input.parent);
      if (input.parent !== undefined && !parent) throw new Error(`Parent of the tree node not found: ${input.parent}`);
      if (parent && shapeComposite.shapeMap[parent.id]) assertEditable(shapeComposite, parent.id);
      const [node, doc] = await treeBuilder.create(input, parent, nextFindex());
      register(input.ref, node);
      docs[node.id] = doc;
      treeNodes.push(node);
    }

    const boards: Shape[] = [];
    const boardRefs: { ref: string }[] = [];
    for (const input of boardInputs) {
      const board = await createBoard(input, nextFindex(), measureText);
      const boardShapes = new Map(board.shapes.map((s) => [s.id, s]));
      [[input.ref, board.shapes[0].id] as const, ...board.refs].forEach(([ref, id]) => {
        register(ref, boardShapes.get(id)!);
        boardRefs.push({ ref });
      });
      Object.assign(docs, board.docs);
      boards.push(...board.shapes);
    }

    const baseShapes = [...shapes, ...tables, ...texts, ...icons, ...treeNodes, ...boards];
    const baseComposite = getNextShapeComposite(shapeComposite, { add: baseShapes });
    // Members have to be whole icons including their label.
    const resolveMember = (key: string) => {
      const target = targetMap.get(key);
      return target && getIconUnit(baseComposite, target);
    };
    const outerCells = createCellsToConnect(baseComposite, connectorInputs, nextFindex, (key) => targetMap.get(key));
    const connectableComposite = getNextShapeComposite(baseComposite, { add: outerCells });
    const connectors = connectorInputs.map((input) => {
      const src = { id: generateUuid(), findex: nextFindex() };
      const connector = createConnector(connectableComposite, input, src, (key) => targetMap.get(key));
      if (input.ref) register(input.ref, connector);
      return connector;
    });

    const { groups, parentIds } = createGroups(
      getNextShapeComposite(connectableComposite, { add: connectors }),
      groupInputs,
      resolveMember,
      register,
    );
    const connectedCells = filterConnectedShapes(outerCells, connectors);
    const groupedShapes = [...baseShapes, ...connectedCells, ...connectors, ...groups].map((s) =>
      parentIds[s.id] ? { ...s, parentId: parentIds[s.id] } : s,
    );
    const groupedInfo = {
      add: groupedShapes,
      update: mapReduce(
        mapFilter(parentIds, (_, id) => !!shapeComposite.shapeMap[id]),
        (parentId) => ({ parentId }),
      ),
    };
    const { layouts, patch: memberPatch } = createLayouts(
      getNextShapeComposite(shapeComposite, groupedInfo),
      layoutInputs,
      layoutAdditionInputs,
      nextFindex,
      resolveMember,
      register,
    );
    const positionedInputs = [
      ...shapeInputs,
      ...tableInputs,
      ...textInputs,
      ...iconInputs,
      ...treeNodeInputs,
      ...boardInputs,
    ];
    [...positionedInputs, ...layoutInputs].forEach((input) => {
      const isPlaced = !!memberPatch[resolveMember(input.ref)!.id] || ("parent" in input && input.parent !== undefined);
      if (!isPlaced && (input.x === undefined || input.y === undefined)) {
        throw new Error(`x and y are required for shapes that aren't members of a layout: ${input.ref}`);
      }
    });
    const settledInfo = getPatchInfoByLayouts(shapeComposite, {
      add: [...groupedShapes, ...layouts].map((s) => ({ ...s, ...memberPatch[s.id] })),
      update: patchPipe(
        [() => groupedInfo.update, () => mapFilter(memberPatch, (_, id) => !!shapeComposite.shapeMap[id])],
        shapeComposite.shapeMap,
      ).patch,
    });
    const patchInfo = avoidIconLabels(
      shapeComposite,
      treeNodes.length > 0 || Object.keys(memberPatch).length > 0
        ? reattachConnectors(shapeComposite, settledInfo, connectors, connectorInputs, (key) => targetMap.get(key))
        : settledInfo,
    );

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
    const issues = await getTextIssues(
      latest,
      documentStore.getDocMap(),
      measureText,
      shapes.map((s) => s.id),
    );
    const textIssues = shapeInputs.flatMap(({ ref }) => {
      const issue = issues.get(shapeIds[ref]);
      return issue ? [{ ref, ...issue }] : [];
    });
    const getBoundsByRef = (inputs: { ref: string }[]) =>
      Object.fromEntries(
        inputs.map(({ ref }) => [ref, getRoundedBounds(latest, getIconUnit(latest, latest.shapeMap[shapeIds[ref]]))]),
      );
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      shapeIds,
      tableBounds: getBoundsByRef(tableInputs),
      textBounds: getBoundsByRef(textInputs),
      iconBounds: iconInputs.length > 0 ? getBoundsByRef(iconInputs) : undefined,
      boardBounds: boardRefs.length > 0 ? getBoundsByRef(boardRefs) : undefined,
      fittedBounds: fittedInputs.length > 0 ? getBoundsByRef(fittedInputs) : undefined,
      layoutBounds: toOptionalMap(
        Object.entries(shapeIds)
          .filter(([, id]) => isPlacedByLayout(latest, latest.shapeMap[id]) && !isIconShape(latest.shapeMap[id]))
          .map(([ref, id]) => [ref, getRoundedBounds(latest, latest.shapeMap[id])]),
      ),
      movedBounds: getMovedBounds(shapeComposite, latest),
      textIssues: textIssues.length > 0 ? textIssues : undefined,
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
    shapes: srcShapeInputs = [],
    connectors: connectorInputs = [],
    layouts: srcLayoutInputs = [],
  }: { shapes?: ShapeUpdateInput[]; connectors?: ConnectorUpdateInput[]; layouts?: LayoutUpdateInput[] },
): Promise<{
  update: Uint8Array;
  shapes: (Pick<ShapeSummary, "id" | "bounds"> & { boundsWithLabel?: Bounds })[];
  /** Bounds of other shapes moved by layouts and trees */
  movedBounds?: { [id: string]: Bounds };
  textIssues?: ({ id: string } & TextIssue)[];
  connectors: ConnectorSummary[];
}> {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const original = shapeStore.shapeComposite;
    const docMap = documentStore.getDocMap();
    const shapeInputs = srcShapeInputs.flatMap((input) => splitIconInput(original, input));
    const layoutInputs = srcLayoutInputs.map((input) => ({
      ...input,
      members: input.members?.map((id) => {
        const member = original.shapeMap[id];
        return member ? getIconUnit(original, member).id : id;
      }),
    }));
    const ids = [...shapeInputs, ...connectorInputs].map((s) => s.id);
    if (new Set(ids).size !== ids.length)
      throw new Error(
        "Each shape can be updated only once in a call. Text of icons is the same as text of their label.",
      );
    const layoutIds = layoutInputs.map((l) => l.id);
    if (new Set(layoutIds).size !== layoutIds.length) {
      throw new Error("Each layout can be updated only once in a call.");
    }
    [...ids, ...layoutIds].forEach((id) => assertEditable(original, id));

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

      if ([input.x, input.y, input.width, input.height].some((v) => v !== undefined)) {
        assertBranchEditable(original, getIconUnit(original, original.shapeMap[id]).id);
      }
      // This has to be the last because the position can change along with the size of the text.
      applyPatch(getTransformPatch(current, input));

      if (input.fitText) {
        const shape = current.shapeMap[id];
        if (!canHaveText(getCommonStruct, shape)) throw new Error(`This shape can't have text: ${id}`);
        const doc = delta ? documentStore.patchDocDryRun(id, delta) : docMap[id];
        const size = hasFixedTextArea(current, shape) && (await getSizeToFitText(shape, doc, measureText));
        if (size) applyPatch(resizeShapeTrees(current, [id], getAffineToResizeFromCenter(shape, size)));
      }
    }

    let findex: string | undefined;
    function nextFindex(): string {
      findex = findex ? generateKeyBetween(findex, null) : shapeStore.createLastIndex();
      return findex;
    }

    const joinedIds = new Set<string>();
    for (const input of layoutInputs) {
      const layout = current.shapeMap[input.id];
      if (!isAlignBoxShape(layout)) throw new Error(`This shape isn't a layout: ${input.id}`);
      assertBranchEditable(original, input.id);
      applyPatch({ [input.id]: getLayoutPatch(layout, input) });
      if (!input.members) continue;

      const members = new Set(input.members);
      const currentMemberIds = current.mergedShapeTreeMap[input.id].children.map((c) => c.id);
      const leavingIds = currentMemberIds.filter((id) => !members.has(id));
      applyPatch(Object.fromEntries(leavingIds.map((id) => [id, { parentId: undefined, findex: nextFindex() }])));
      assertNewMembers(original, input.members, joinedIds);
      applyPatch(getPatchToJoinLayout(current, input.id, input.members, nextFindex));
    }

    // Connectors have to be updated after layouts settle shapes, because their sides and routes depend on the positions.
    const settledPatch = getPatchInfoByLayouts(original, { update: patch }).update ?? {};
    const settled = getNextShapeComposite(original, { update: settledPatch });
    const outerCells = createCellsToConnect(settled, connectorInputs, nextFindex);
    const connectableComposite = getNextShapeComposite(settled, { add: outerCells });
    const connectorPatch = Object.fromEntries(
      connectorInputs.map((input) => {
        const line = settled.shapeMap[input.id];
        if (!isLineShape(line)) throw new Error(`This shape isn't a connector: ${input.id}`);
        return [input.id, getConnectorPatch(connectableComposite, line, input)];
      }),
    );

    const connectedCells = filterConnectedShapes(outerCells, Object.values(connectorPatch));
    const connectorInfo =
      connectorInputs.length > 0
        ? getPatchInfoByLayouts(settled, { add: connectedCells, update: connectorPatch })
        : undefined;
    const layoutInfo = avoidIconLabels(original, {
      add: connectorInfo?.add,
      update: patchPipe([() => settledPatch, () => connectorInfo?.update ?? {}], original.shapeMap).patch,
    });
    const layoutPatch = layoutInfo.update ?? {};

    // Labels have to be placed after the paths of connectors are settled.
    const next = getNextShapeComposite(original, { add: layoutInfo.add, update: layoutPatch });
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
    for (const input of connectorInputs) {
      if (!input.labels) continue;

      const currentLabels = getLabels(original, input.id);
      currentLabels.forEach(({ id }) => {
        assertEditable(original, id);
        if (ids.includes(id)) throw new Error(`This label is replaced by "labels" of its connector: ${id}`);
        deletedLabelIds.push(id);
      });
      for (const labelInput of input.labels) {
        const line = next.shapeMap[input.id] as LineShape;
        const [label, doc] = await createLabel(line, labelInput, measureText, nextFindex());
        labels.push(label);
        docPatch[label.id] = doc;
      }
    }

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.patchEntities(layoutPatch);
      shapeStore.deleteEntities(deletedLabelIds);
      documentStore.deleteDocs(deletedLabelIds);
      shapeStore.addEntities([...(layoutInfo.add ?? []), ...labels]);
      documentStore.patchDocs(docPatch);
    });

    const latest = shapeStore.shapeComposite;
    // Connectors follow updated shapes.
    const updatedLineIds = [...new Set([...connectorInputs.map((c) => c.id), ...Object.keys(layoutPatch)])].filter(
      (id) => {
        const shape = latest.shapeMap[id];
        return shape && isLineShape(shape);
      },
    );
    const checkedIds = Object.keys({ ...layoutPatch, ...docPatch }).filter(
      (id) => original.shapeMap[id] && (docPatch[id] || !hasSameTextArea(original.shapeMap[id], latest.shapeMap[id])),
    );
    const issues = await getTextIssues(latest, documentStore.getDocMap(), measureText, checkedIds);
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      textIssues: issues.size > 0 ? Array.from(issues, ([id, issue]) => ({ id, ...issue })) : undefined,
      shapes: srcShapeInputs.map(({ id }) => {
        const shape = latest.shapeMap[id];
        const unit = getIconUnit(latest, shape);
        return {
          id,
          bounds: getRoundedBounds(latest, shape),
          boundsWithLabel: unit === shape ? undefined : getRoundedBounds(latest, unit),
        };
      }),
      movedBounds: getMovedBounds(original, latest, new Set(shapeInputs.map((s) => s.id))),
      connectors: updatedLineIds.map((id) => getConnectorSummary(latest, id)),
    };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Updates cells, rows and columns of a table, and returns the update to send to the app.
 */
export async function updateTableInSheet(
  ydoc: Y.Doc,
  measureText: MeasureText,
  input: TableUpdateInput,
): Promise<
  {
    update: Uint8Array;
    id: string;
    bounds: Bounds;
    connectors: ConnectorSummary[];
    detachedConnectorIds?: string[];
    /** Bounds of other shapes moved by layouts */
    movedBounds?: { [id: string]: Bounds };
  } & TableSummary
> {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const shapeComposite = shapeStore.shapeComposite;
    assertEditable(shapeComposite, input.id);

    let findex: string | undefined;
    const nextFindex = () => (findex = findex ? generateKeyBetween(findex, null) : shapeStore.createLastIndex());
    const tablePatch = await getTableUpdateInfo(
      shapeComposite,
      documentStore.getDocMap(),
      documentStore.patchDocDryRun,
      nextFindex,
      measureText,
      input,
    );
    [...Object.keys(tablePatch.update), ...Object.keys(tablePatch.docPatch)]
      .filter((id) => shapeComposite.shapeMap[id])
      .forEach((id) => assertEditable(shapeComposite, id));

    // Contents of cells can have children.
    const deleteInfo = getEntityPatchByDelete(shapeComposite, tablePatch.delete);
    const update = { ...deleteInfo.update };
    Object.entries(tablePatch.update).forEach(([id, val]) => (update[id] = { ...update[id], ...val }));
    const patchInfo = avoidIconLabels(
      shapeComposite,
      getPatchInfoByLayouts(shapeComposite, { ...deleteInfo, add: tablePatch.add, update }),
    );
    const deletedIds = Array.from(new Set(patchInfo.delete));
    deletedIds.forEach((id) => assertEditable(shapeComposite, id));

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.addEntities(patchInfo.add ?? []);
      shapeStore.patchEntities(patchInfo.update ?? {});
      shapeStore.deleteEntities(deletedIds);
      documentStore.deleteDocs(deletedIds);
      documentStore.patchDocs(tablePatch.docPatch);
    });

    // Connectors have to be attached to new cells after the layout of the table is settled.
    const settled = shapeStore.shapeComposite;
    const restored = getPatchInfoToRestoreRowConnections(
      settled,
      settled.shapeMap[input.id] as TableShape,
      getRowConnections(shapeComposite, shapeComposite.shapeMap[input.id] as TableShape),
      nextFindex,
    );
    const restoredInfo = getPatchInfoByLayouts(settled, restored);
    ydoc.transact(() => {
      shapeStore.addEntities(restoredInfo.add ?? []);
      shapeStore.patchEntities(restoredInfo.update ?? {});
    });

    const latest = shapeStore.shapeComposite;
    const connectorIds = getConnectedLineIds(latest, input.id);
    const countEnds = (ids: string[], id: string) => ids.filter((v) => v === id).length;
    const srcConnectorIds = getConnectedLineIds(shapeComposite, input.id);
    const detachedConnectorIds = Array.from(new Set(srcConnectorIds)).filter(
      (id) => countEnds(connectorIds, id) < countEnds(srcConnectorIds, id),
    );
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      ...getTableResult(latest, documentStore.getDocMap(), input.id)!,
      connectors: Array.from(new Set(connectorIds)).map((id) => getConnectorSummary(latest, id)),
      detachedConnectorIds: detachedConnectorIds.length > 0 ? detachedConnectorIds : undefined,
      movedBounds: getMovedBounds(shapeComposite, latest, new Set([input.id])),
    };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Adds columns, lanes and cards to a board, moves its cards, and returns the update to send to the app.
 */
export async function updateBoardInSheet(
  ydoc: Y.Doc,
  measureText: MeasureText,
  input: BoardUpdateInput,
): Promise<{
  update: Uint8Array;
  id: string;
  bounds: Bounds;
  shapeIds: { [ref: string]: string };
  /** Bounds of new shapes by "ref", and moved cards by ID */
  boardBounds: { [key: string]: Bounds };
  /** Bounds of shapes outside the board moved by layouts */
  movedBounds?: { [id: string]: Bounds };
  /** Connectors following shapes in the board */
  connectors: ConnectorSummary[];
}> {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const shapeComposite = shapeStore.shapeComposite;
    const movedIds = (input.moveCards ?? []).map((c) => c.id);
    [input.id, ...movedIds].forEach((id) => assertEditable(shapeComposite, id));
    const { add, update, docs, shapeIds } = getBoardUpdateInfo(shapeComposite, input);

    // Text has to be measured with the width settled by the board, and then the board has to be arranged again.
    const arranged = getNextShapeComposite(shapeComposite, getPatchInfoByLayouts(shapeComposite, { add, update }));
    const docMap = { ...documentStore.getDocMap(), ...docs };
    const resizedIds = movedIds.filter((id) => !hasSameTextWidth(shapeComposite.shapeMap[id], arranged.shapeMap[id]));
    const fitPatch: { [id: string]: Partial<Shape> } = {};
    await Promise.all(
      [...add.map((s) => s.id), ...resizedIds].map(async (id) => {
        if (docMap[id]) fitPatch[id] = (await getPatchToFitText(arranged.shapeMap[id], docMap[id], measureText)) ?? {};
      }),
    );
    const patchInfo = avoidIconLabels(
      shapeComposite,
      getPatchInfoByLayouts(shapeComposite, {
        add: add.map((s) => ({ ...s, ...fitPatch[s.id] })),
        update: Object.fromEntries(Object.entries(update).map(([id, patch]) => [id, { ...patch, ...fitPatch[id] }])),
      }),
    );

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.addEntities(patchInfo.add ?? []);
      shapeStore.patchEntities(patchInfo.update ?? {});
      documentStore.patchDocs(docs);
    });

    const latest = shapeStore.shapeComposite;
    const getBounds = (id: string) => getRoundedBounds(latest, latest.shapeMap[id]);
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      id: input.id,
      bounds: getBounds(input.id),
      shapeIds,
      boardBounds: Object.fromEntries(
        [...Object.entries(shapeIds), ...movedIds.map((id) => [id, id])].map(([key, id]) => [key, getBounds(id)]),
      ),
      movedBounds: getMovedBounds(shapeComposite, latest, new Set([input.id])),
      connectors: Object.keys(patchInfo.update ?? {})
        .filter((id) => isLineShape(latest.shapeMap[id]))
        .map((id) => getConnectorSummary(latest, id)),
    };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
  }
}

/**
 * Returns IDs of lines connected to the table or its contents.
 * The same ID appears twice when both ends are connected.
 */
function getConnectedLineIds(shapeComposite: ShapeComposite, tableId: string): string[] {
  return shapeComposite.shapes.filter(isLineShape).flatMap((line) =>
    [line.pConnection, line.qConnection]
      .map((c) => c && shapeComposite.shapeMap[c.id])
      .filter((s) => s && (s.id === tableId || s.parentId === tableId))
      .map(() => line.id),
  );
}

function getTableResult(shapeComposite: ShapeComposite, docMap: { [id: string]: DocOutput }, id: string) {
  const table = shapeComposite.shapeMap[id];
  if (!table || !isTableShape(table)) return;
  return { id, bounds: getRoundedBounds(shapeComposite, table), ...summarizeTable(shapeComposite, table, docMap) };
}

/**
 * Returns true when the table in "ydoc" has the same number of rows and columns.
 */
export function hasSameTableSize(ydoc: Y.Doc, id: string, rows: TableSummary["rows"]): boolean {
  const shapeStore = newShapeStore({ ydoc });
  const result = getTableResult(shapeStore.shapeComposite, {}, id);
  shapeStore.dispose();
  return result?.rows.length === rows.length && result.rows[0]?.length === rows[0]?.length;
}

/**
 * Deletes shapes from the doc, and returns the update to send to the app.
 * "deletedIds" includes shapes deleted along with the targets. e.g. children, groups getting empty.
 */
export function deleteShapesFromSheet(
  ydoc: Y.Doc,
  ids: string[],
): { update: Uint8Array; deletedIds: string[]; movedBounds?: { [id: string]: Bounds } } {
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  try {
    const shapeComposite = shapeStore.shapeComposite;
    ids.forEach((id) => assertEditable(shapeComposite, id));
    ids = ids.map((id) => getIconUnit(shapeComposite, shapeComposite.shapeMap[id]).id);
    // Descendants of tree nodes aren't their children as shapes.
    const targetIds = Array.from(
      new Set(
        ids.flatMap((id) => {
          const shape = shapeComposite.shapeMap[id];
          return isTreeNodeShape(shape) && isValidTreeNode(shapeComposite, shape)
            ? getTreeBranchIds(shapeComposite, [id])
            : [id];
        }),
      ),
    );

    const patchInfo = avoidIconLabels(
      shapeComposite,
      getPatchInfoByLayouts(shapeComposite, getEntityPatchByDelete(shapeComposite, targetIds)),
    );
    const deletedIds = Array.from(new Set(patchInfo.delete));
    deletedIds.forEach((id) => assertEditable(shapeComposite, id));

    const stateVector = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      shapeStore.patchEntities(patchInfo.update ?? {});
      shapeStore.deleteEntities(deletedIds);
      documentStore.deleteDocs(deletedIds);
    });
    return {
      update: Y.encodeStateAsUpdate(ydoc, stateVector),
      deletedIds,
      movedBounds: getMovedBounds(shapeComposite, shapeStore.shapeComposite),
    };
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

/**
 * Children are transformed along with their parent.
 */
function assertBranchEditable(shapeComposite: ShapeComposite, id: string) {
  shapeComposite.getAllBranchMergedShapes([id]).forEach((s) => assertEditable(shapeComposite, s.id));
}

function getTransformPatch(
  shapeComposite: ShapeComposite,
  { id, x, y, width, height }: ShapeUpdateInput,
): { [id: string]: Partial<Shape> } {
  const shape = shapeComposite.shapeMap[id];
  if ([x, y, width, height].every((v) => v === undefined)) return {};

  const icon = isIconShape(shape) && getLabeledIcon(shapeComposite, id);
  if (icon) return getPatchToTransformLabeledIcon(shapeComposite, icon, { x, y, width, height });

  if (isLineShape(shape)) {
    throw new Error(
      `Lines can't be moved or resized. Update connected shapes, or from, to and points of the connector instead: ${id}`,
    );
  }

  if ((x !== undefined || y !== undefined) && isPlacedByBoard(shapeComposite, shape)) {
    throw new Error(`Columns, lanes and cards are placed by their board, so they can't be moved by x and y: ${id}`);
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

/**
 * Texts of icons belong to their label.
 */
function splitIconInput(shapeComposite: ShapeComposite, input: ShapeUpdateInput): ShapeUpdateInput[] {
  const shape = shapeComposite.shapeMap[input.id];
  if (!shape || !isIconShape(shape)) return [input];

  const { id, x, y, width, height, fill, stroke, strokeWidth, lineStyle, ...textInput } = {
    ...input,
    fitText: undefined,
  };
  // Icons are square, so one of the sizes is enough.
  const imageInput = {
    id,
    x,
    y,
    width: width ?? height,
    height: height ?? width,
    fill,
    stroke,
    strokeWidth,
    lineStyle,
  };
  if (Object.values(textInput).every((v) => v === undefined)) return [imageInput];

  const icon = getLabeledIcon(shapeComposite, id);
  if (!icon) throw new Error(`This icon doesn't have a label. Delete it and add it again with a label: ${id}`);
  return [imageInput, { ...textInput, id: icon.label.id }];
}

function getStylePatch(shape: Shape, input: Pick<ShapeUpdateInput, "fill" | keyof StrokeInput>): Partial<Shape> {
  const stroke = getStrokePatch(input);
  return updateCommonStyle(getCommonStruct, shape, {
    ...(input.fill ? { fill: parsePaint(input.fill) } : {}),
    ...(stroke ? { stroke } : {}),
  });
}

function hasSameTextArea(a: Shape, b?: Shape): boolean {
  if (!b) return true;
  const [rectA, rectB] = [a, b].map((s) => getTextRangeRect(getCommonStruct, s));
  return (
    round(rectA?.width ?? 0) === round(rectB?.width ?? 0) && round(rectA?.height ?? 0) === round(rectB?.height ?? 0)
  );
}

function hasSameTextWidth(a: Shape, b: Shape): boolean {
  const [rectA, rectB] = [a, b].map((s) => getTextRangeRect(getCommonStruct, s));
  return round(rectA?.width ?? 0) === round(rectB?.width ?? 0);
}

function getRoundedBounds(shapeComposite: ShapeComposite, shape: Shape): Bounds {
  return roundBounds(shapeComposite.getWrapperRect(shape));
}

function roundBounds(rect: Bounds): Bounds {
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

/**
 * Returns blank cells required by connectors attached to rows.
 */
function createCellsToConnect(
  shapeComposite: ShapeComposite,
  inputs: ConnectorInput[],
  nextFindex: () => string,
  resolveTarget: (key: string) => Shape | undefined = (key) => shapeComposite.shapeMap[key],
): Shape[] {
  const ret: Shape[] = [];
  let current = shapeComposite;
  function add(target: string | IVec2 | undefined, currentTargetId: string | undefined, row: number | undefined) {
    let shape = typeof target === "string" ? resolveTarget(target) : undefined;
    if (target === undefined && currentTargetId) {
      const currentTarget = current.shapeMap[currentTargetId];
      const tableRow = currentTarget && isPlainCell(current, currentTarget) && getTableRowOf(current, currentTarget);
      shape = tableRow ? tableRow[0] : currentTarget;
      row ??= tableRow ? tableRow[1] : undefined;
    }
    if (row === undefined || !shape || !isTableShape(shape)) return;
    const cells = createOuterCells(current, shape, row, nextFindex);
    if (cells.length > 0) assertEditable(current, shape.id);
    ret.push(...cells);
    current = getNextShapeComposite(current, { add: cells });
  }

  inputs.forEach((input) => {
    const line = "id" in input ? shapeComposite.shapeMap[input.id as string] : undefined;
    const { pConnection, qConnection } = line && isLineShape(line) ? line : {};
    add(input.from, pConnection?.id, input.fromRow);
    add(input.to, qConnection?.id, input.toRow);
  });
  return ret;
}

function filterConnectedShapes(shapes: Shape[], lines: Partial<LineShape>[]): Shape[] {
  const ids = new Set(lines.flatMap((l) => [l.pConnection?.id, l.qConnection?.id]));
  return shapes.filter((s) => ids.has(s.id));
}

function createShapeFromInput(input: NewShapeInput, findex: string): Shape {
  const { type, width, height } = input;
  const base = {
    id: generateUuid(),
    findex,
    p: { x: input.x ?? 0, y: input.y ?? 0 },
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
  input: TextStyleInput & { text: TextInput },
  measureText: MeasureText,
  key: string,
  src: Partial<TextShape>,
): Promise<[TextShape, DocOutput]> {
  assertTextShapeContent(input.text, key);
  const inline = getInlineAttributes(input);
  const doc = createDoc(input.text, inline, { align: "left", ...getBlockAttributes(input) });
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
  const [label, doc] = await createText({ textAlign: "center", ...input }, measureText, `a label of ${line.id}`, src);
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

/**
 * Layouts can contain preceding ones.
 */
function createLayouts(
  shapeComposite: ShapeComposite,
  inputs: NewLayoutInput[],
  additionInputs: LayoutAdditionInput[],
  nextFindex: () => string,
  resolveTarget: (key: string) => Shape | undefined,
  register: (ref: string, layout: Shape) => void,
): { layouts: Shape[]; patch: { [id: string]: Partial<Shape> } } {
  const layouts: Shape[] = [];
  const patch: { [id: string]: Partial<Shape> } = {};
  const joinedIds = new Set<string>();
  let current = shapeComposite;

  function resolveMembers(members: string[]): Shape[] {
    const targets = members.map((key) => {
      const target = resolveTarget(key);
      if (!target) throw new Error(`Layout member not found: ${key}`);
      return current.shapeMap[target.id];
    });
    assertNewMembers(
      current,
      targets.map((s) => s.id),
      joinedIds,
    );
    return targets;
  }

  function join(layoutId: string, ids: string[], nextMemberFindex: () => string) {
    const joinPatch = getPatchToJoinLayout(current, layoutId, ids, nextMemberFindex);
    Object.assign(patch, joinPatch);
    current = getNextShapeComposite(current, { update: joinPatch });
  }

  inputs.forEach((input) => {
    const targets = resolveMembers(input.members);
    const layout = createLayout(input, getFindexForLayout(current, targets));
    register(input.ref, layout);
    layouts.push(layout);
    current = getNextShapeComposite(current, { add: [layout] });
    join(
      layout.id,
      targets.map((s) => s.id),
      nextFindex,
    );
  });

  additionInputs.forEach(({ id, members, before }) => {
    assertEditable(current, id);
    const layout = current.shapeMap[id];
    if (!isAlignBoxShape(layout)) throw new Error(`This shape isn't a layout: ${id}`);
    const targetIds = resolveMembers(members).map((s) => s.id);
    const siblings = current.mergedShapeTreeMap[id].children
      .map((c) => current.shapeMap[c.id])
      .filter((s) => !targetIds.includes(s.id));
    const beforeId = before && resolveTarget(before)?.id;
    const index = before ? siblings.findIndex((s) => s.id === beforeId) : siblings.length;
    if (index < 0) throw new Error(`"before" must be another member of the layout: ${before}`);
    let findex: string | null = siblings[index - 1]?.findex ?? null;
    join(id, targetIds, () => (findex = generateKeyBetweenAllowSame(findex, siblings[index]?.findex ?? null)));
  });

  return { layouts, patch };
}

/**
 * Adopts the backmost member for the same reason as groups.
 * When it's in another layout, the new layout should be right in front of that layout, not in front of connectors.
 */
function getFindexForLayout(shapeComposite: ShapeComposite, members: Shape[]): string {
  const roots = members.map((s) => shapeComposite.shapeMap[shapeComposite.getBranchPathTo(s.id)[0] ?? s.id]);
  const backmost = roots.reduce((a, b) => (a.findex < b.findex ? a : b));
  if (members.some((s) => s.id === backmost.id)) return backmost.findex;

  const siblings = shapeComposite.mergedShapeTree;
  const next = siblings[siblings.findIndex((t) => t.id === backmost.id) + 1];
  return generateKeyBetweenAllowSame(backmost.findex, next ? shapeComposite.shapeMap[next.id].findex : null);
}

function assertNewMembers(shapeComposite: ShapeComposite, ids: string[], joinedIds: Set<string>) {
  ids.forEach((id) => {
    // Members are moved by the layout.
    assertEditable(shapeComposite, id);
    assertBranchEditable(shapeComposite, id);
    if (joinedIds.has(id)) throw new Error(`Each shape can belong to only one layout, and only once: ${id}`);
    joinedIds.add(id);
  });
}

/**
 * Attaches connectors again, because their sides were chosen before layouts settled the positions of shapes.
 */
function reattachConnectors(
  shapeComposite: ShapeComposite,
  patchInfo: EntityPatchInfo<Shape>,
  connectors: LineShape[],
  inputs: NewConnectorInput[],
  resolveTarget: (key: string) => Shape | undefined,
): EntityPatchInfo<Shape> {
  const settled = getNextShapeComposite(shapeComposite, patchInfo);
  const patch: { [id: string]: Partial<Shape> } = {};
  connectors.forEach(({ id }, i) => {
    const line = settled.shapeMap[id] as LineShape;
    const input = inputs[i];
    // Points in groups may have been moved by layouts.
    if (line.parentId && (typeof input.from !== "string" || typeof input.to !== "string" || input.points)) return;
    patch[id] = getConnectorPatch(settled, line, input, (key) => settled.shapeMap[resolveTarget(key)?.id ?? ""]);
  });
  return connectors.length > 0 ? mergeConnectorPatch(shapeComposite, patchInfo, settled, patch) : patchInfo;
}

/**
 * Connectors changed by "patchInfo" can cross labels of icons, because one of the ends has moved.
 */
function avoidIconLabels(shapeComposite: ShapeComposite, patchInfo: EntityPatchInfo<Shape>): EntityPatchInfo<Shape> {
  const settled = getNextShapeComposite(shapeComposite, patchInfo);
  const patch: { [id: string]: Partial<Shape> } = {};
  Object.keys(patchInfo.update ?? {}).forEach((id) => {
    const line = settled.shapeMap[id];
    const linePatch = line && isLineShape(line) && getPatchToAvoidIconLabels(settled, line);
    if (linePatch) patch[id] = linePatch;
  });
  return Object.keys(patch).length > 0 ? mergeConnectorPatch(shapeComposite, patchInfo, settled, patch) : patchInfo;
}

function mergeConnectorPatch(
  shapeComposite: ShapeComposite,
  patchInfo: EntityPatchInfo<Shape>,
  settled: ShapeComposite,
  connectorPatch: { [id: string]: Partial<Shape> },
): EntityPatchInfo<Shape> {
  const nextPatch = getPatchAfterLayouts(settled, { update: connectorPatch });
  const addedIds = new Set(patchInfo.add?.map((s) => s.id));
  return {
    ...patchInfo,
    add: patchInfo.add?.map((s) => ({ ...s, ...nextPatch[s.id] })),
    update: patchPipe(
      [() => patchInfo.update ?? {}, () => mapFilter(nextPatch, (_, id) => !addedIds.has(id))],
      shapeComposite.shapeMap,
    ).patch,
  };
}

function isPlacedByLayout(shapeComposite: ShapeComposite, shape: Shape): boolean {
  return isAlignBoxShape(shape) || isTreeShapeBase(shape) || isLayoutMember(shapeComposite, shape);
}

/**
 * Returns bounds of existing shapes moved by layouts, so that the client can notice changes outside the input.
 * Boards represent their columns, lanes and cards, because even a small change moves many of them.
 */
function getMovedBounds(
  original: ShapeComposite,
  latest: ShapeComposite,
  ignoredIds = new Set<string>(),
): { [id: string]: Bounds } | undefined {
  return toOptionalMap(
    latest.shapes
      .filter((s) => original.shapeMap[s.id] && (isPlacedByLayout(latest, s) || isBoardRootShape(s)))
      // Clients refer to icons having labels by the image.
      .map<[string, Shape]>((s) => [getLabeledIcon(latest, s.id)?.image.id ?? s.id, s])
      .filter(([id]) => !ignoredIds.has(id))
      .map<[string, Bounds, Bounds]>(([id, s]) => [
        id,
        getRoundedBounds(latest, s),
        getRoundedBounds(original, original.shapeMap[s.id]),
      ])
      .filter(([, a, b]) => a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height)
      .map(([id, bounds]) => [id, bounds]),
  );
}

function toOptionalMap<T>(entries: [string, T][]): { [key: string]: T } | undefined {
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
