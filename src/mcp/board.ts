import { BOARD_FINDEX_RANGES, getNextBoardLayout } from "../composables/boardHandler";
import { getNextShapeComposite, newShapeComposite, type ShapeComposite } from "../composables/shapeComposite";
import type { Shape } from "../models";
import type { DocOutput } from "../models/document";
import { createShape, getCommonStruct } from "../shapes";
import { type BoardCardShape, isBoardCardShape } from "../shapes/board/boardCard";
import { isBoardColumnShape } from "../shapes/board/boardColumn";
import { isBoardLaneShape } from "../shapes/board/boardLane";
import { isBoardRootShape } from "../shapes/board/boardRoot";
import { createFillStyle } from "../utils/fillStyle";
import { generateKeyBetweenAllowSame, generateNKeysBetween } from "../utils/findex";
import { generateUuid } from "../utils/random";
import { createStrokeStyle } from "../utils/strokeStyle";
import { getStrokePatch, parsePaint, type StrokeInput } from "./style";
import {
  createDoc,
  getBlockAttributes,
  getInlineAttributes,
  getPatchToFitText,
  type MeasureText,
  type TextInput,
  type TextStyleInput,
} from "./text";

type BoardStyleInput = StrokeInput & { fill?: string };

export type NewBoardSectionInput = BoardStyleInput & { ref: string; title?: TextInput };

export type NewBoardCardInput = BoardStyleInput &
  TextStyleInput & {
    ref?: string;
    /** "ref" of the column */
    column: string;
    /** "ref" of the lane */
    lane?: string;
    text?: TextInput;
  };

export type NewBoardInput = BoardStyleInput & {
  ref: string;
  x?: number;
  y?: number;
  title?: TextInput;
  columns: NewBoardSectionInput[];
  lanes?: NewBoardSectionInput[];
  cards?: NewBoardCardInput[];
};

export type BoardCardSummary = {
  columnId?: string;
  laneId?: string;
};

/** "before" is "ref" or ID of the entity next to it. */
type BoardPositionInput = { before?: string };

/**
 * "ref" and ID are available to specify columns, lanes and cards.
 */
export type BoardUpdateInput = {
  id: string;
  addColumns?: (NewBoardSectionInput & BoardPositionInput)[];
  addLanes?: (NewBoardSectionInput & BoardPositionInput)[];
  addCards?: (Omit<NewBoardCardInput, "column"> & BoardPositionInput & { column?: string })[];
  /** "lane" is null to move the card out of lanes. */
  moveCards?: (BoardPositionInput & { id: string; column?: string; lane?: string | null })[];
};

/**
 * The root is the first of returned shapes.
 * "refs" has the ID of each column, lane and card having "ref".
 */
export async function createBoard(
  input: NewBoardInput,
  findex: string,
  measureText: MeasureText,
): Promise<{ shapes: Shape[]; docs: { [id: string]: DocOutput }; refs: [ref: string, id: string][] }> {
  const { ref, columns, lanes = [], cards = [] } = input;
  if (columns.length === 0) throw new Error(`Boards need one or more columns: ${ref}`);

  const docs: { [id: string]: DocOutput } = {};
  const refs: [string, string][] = [];
  const root = createShape(getCommonStruct, "board_root", {
    ...getBaseAttributes(input, findex),
    p: { x: input.x ?? 0, y: input.y ?? 0 },
  });
  docs[root.id] = createDoc(input.title ?? "", {}, {});

  function createSections(type: "column" | "lane", inputs: NewBoardSectionInput[]): [Shape[], Map<string, string>] {
    const [from, to] = BOARD_FINDEX_RANGES[type];
    const findexes = generateNKeysBetween(from, to, inputs.length);
    const ids = new Map<string, string>();
    const sections = inputs.map((section, i) => {
      const shape = createShape(getCommonStruct, `board_${type}`, {
        ...getBaseAttributes(section, findexes[i]),
        parentId: root.id,
      });
      docs[shape.id] = createDoc(section.title ?? "", {}, {});
      refs.push([section.ref, shape.id]);
      ids.set(section.ref, shape.id);
      return shape;
    });
    return [sections, ids];
  }

  const [columnShapes, columnIds] = createSections("column", columns);
  const [laneShapes, laneIds] = createSections("lane", lanes);
  const [cardFrom, cardTo] = BOARD_FINDEX_RANGES.card;
  const cardFindexes = generateNKeysBetween(cardFrom, cardTo, cards.length);
  const cardShapes = cards.map((card, i) => {
    const columnId = columnIds.get(card.column);
    if (!columnId) throw new Error(`Column not found in the board "${ref}": ${card.column}`);
    const laneId = card.lane === undefined ? "" : laneIds.get(card.lane);
    if (laneId === undefined) throw new Error(`Lane not found in the board "${ref}": ${card.lane}`);

    const shape = createShape<BoardCardShape>(getCommonStruct, "board_card", {
      ...getBaseAttributes(card, cardFindexes[i]),
      parentId: root.id,
      columnId,
      laneId,
    });
    docs[shape.id] = createDoc(card.text ?? "", getInlineAttributes(card), getBlockAttributes(card));
    if (card.ref !== undefined) refs.push([card.ref, shape.id]);
    return shape;
  });

  const shapes = [root, ...columnShapes, ...laneShapes, ...cardShapes];
  return { shapes: await arrangeNewBoard(shapes, docs, measureText), docs, refs };
}

/**
 * The layout logic should be applied to returned values.
 * New columns, lanes and cards can be referred to by following ones.
 */
export function getBoardUpdateInfo(
  shapeComposite: ShapeComposite,
  input: BoardUpdateInput,
): {
  add: Shape[];
  update: { [id: string]: Partial<Shape> };
  docs: { [id: string]: DocOutput };
  shapeIds: { [ref: string]: string };
} {
  const root = shapeComposite.shapeMap[input.id];
  if (!root || !isBoardRootShape(root)) throw new Error(`This shape isn't a board: ${input.id}`);

  const add: Shape[] = [];
  const moved = new Set<string>();
  const docs: { [id: string]: DocOutput } = {};
  const shapeIds: { [ref: string]: string } = {};
  // These are always in the order of the arrangement.
  const children = shapeComposite.mergedShapeTreeMap[root.id].children.map((c) => shapeComposite.shapeMap[c.id]);
  const [columns, columnPatch] = settleFindex<Shape>("column", children.filter(isBoardColumnShape));
  const [lanes, lanePatch] = settleFindex<Shape>("lane", children.filter(isBoardLaneShape));
  const [cards, cardPatch] = settleFindex("card", children.filter(isBoardCardShape));
  const update: { [id: string]: Partial<BoardCardShape> } = { ...columnPatch, ...lanePatch, ...cardPatch };

  function find<T extends Shape>(list: T[], key: string, label: string): T {
    const id = Object.hasOwn(shapeIds, key) ? shapeIds[key] : key;
    const ret = list.find((s) => s.id === id);
    if (!ret) throw new Error(`${label} not found in the board: ${key}`);
    return ret;
  }

  function register(ref: string | undefined, shape: Shape, doc: DocOutput) {
    if (ref !== undefined) {
      if (Object.hasOwn(shapeIds, ref) || shapeComposite.shapeMap[ref]) {
        throw new Error(`"ref" must be unique and differ from existing shape IDs: ${ref}`);
      }
      shapeIds[ref] = shape.id;
    }
    add.push(shape);
    docs[shape.id] = doc;
  }

  /** "siblings" have to be in order. The end is the default position. */
  function getFindexBefore(type: keyof typeof BOARD_FINDEX_RANGES, siblings: Shape[], next?: Shape): string {
    const [from, to] = BOARD_FINDEX_RANGES[type];
    const index = next ? siblings.indexOf(next) : siblings.length;
    return generateKeyBetweenAllowSame(siblings[index - 1]?.findex ?? from, next?.findex ?? to);
  }

  function addSection(type: "column" | "lane", list: Shape[], section: NewBoardSectionInput & BoardPositionInput) {
    const next =
      section.before === undefined ? undefined : find(list, section.before, type === "column" ? "Column" : "Lane");
    const shape = createShape(getCommonStruct, `board_${type}`, {
      ...getBaseAttributes(section, getFindexBefore(type, list, next)),
      parentId: root.id,
    });
    register(section.ref, shape, createDoc(section.title ?? "", {}, {}));
    list.splice(next ? list.indexOf(next) : list.length, 0, shape);
  }
  input.addColumns?.forEach((section) => addSection("column", columns, section));
  input.addLanes?.forEach((section) => addSection("lane", lanes, section));

  /** Cards in missing lanes are arranged as ones without any lane. */
  const getLaneId = (card: BoardCardShape) => (lanes.some((l) => l.id === card.laneId) ? card.laneId : "");

  function getCardPosition(
    { column, lane, before }: BoardPositionInput & { column?: string; lane?: string | null },
    current?: BoardCardShape,
  ): Pick<BoardCardShape, "columnId" | "laneId" | "findex"> {
    const next = before === undefined ? undefined : find(cards, before, "Card");
    const base = next ?? current;
    const columnId = column === undefined ? base?.columnId : find(columns, column, "Column").id;
    if (!columns.some((c) => c.id === columnId)) throw new Error("Specify the column that the card belongs to.");
    // Empty strings represent no lane in the app.
    const laneId = lane ? find(lanes, lane, "Lane").id : lane !== undefined || !base ? "" : getLaneId(base);
    if (next && (next.columnId !== columnId || getLaneId(next) !== laneId)) {
      throw new Error(`"before" must be a card in the same column and lane: ${before}`);
    }
    const siblings = cards.filter((c) => c.columnId === columnId && getLaneId(c) === laneId);
    return { columnId: columnId!, laneId, findex: getFindexBefore("card", siblings, next) };
  }

  function insertCard(card: BoardCardShape) {
    const index = cards.findIndex((c) => c.findex > card.findex);
    cards.splice(index < 0 ? cards.length : index, 0, card);
  }

  input.addCards?.forEach((card) => {
    const { findex, ...cell } = getCardPosition(card);
    const shape = createShape<BoardCardShape>(getCommonStruct, "board_card", {
      ...getBaseAttributes(card, findex),
      parentId: root.id,
      ...cell,
    });
    register(card.ref, shape, createDoc(card.text ?? "", getInlineAttributes(card), getBlockAttributes(card)));
    insertCard(shape);
  });

  input.moveCards?.forEach(({ id, ...position }) => {
    if (position.before === id) throw new Error(`Cards can't be placed before themselves: ${id}`);
    const card = cards.find((c) => c.id === id);
    if (!card || !shapeComposite.shapeMap[id]) throw new Error(`Card not found in the board: ${id}`);
    if (moved.has(id)) throw new Error(`Each card can be moved only once in a call: ${id}`);

    moved.add(id);
    cards.splice(cards.indexOf(card), 1);
    update[id] = getCardPosition(position, card);
    insertCard({ ...card, ...update[id] });
  });

  return { add, update, docs, shapeIds };
}

/**
 * Boards duplicated or pasted in the app have "findex" out of the ranges, and nothing can be inserted properly.
 * This assigns proper values in the same order.
 */
function settleFindex<T extends Shape>(
  type: keyof typeof BOARD_FINDEX_RANGES,
  shapes: T[],
): [shapes: T[], patch: { [id: string]: { findex: string } }] {
  const [from, to] = BOARD_FINDEX_RANGES[type];
  if (shapes.every((s) => from < s.findex && s.findex < to)) return [shapes, {}];

  const findexes = generateNKeysBetween(from, to, shapes.length);
  return [
    shapes.map((s, i) => ({ ...s, findex: findexes[i] })),
    Object.fromEntries(shapes.map((s, i) => [s.id, { findex: findexes[i] }])),
  ];
}

/**
 * Widths depend on the arrangement and heights depend on the widths, so that the board has to be arranged twice.
 */
async function arrangeNewBoard(
  shapes: Shape[],
  docs: { [id: string]: DocOutput },
  measureText: MeasureText,
): Promise<Shape[]> {
  const composite = newShapeComposite({ shapes, getStruct: getCommonStruct });
  const rootId = shapes[0].id;
  const arranged = getNextShapeComposite(composite, { update: getNextBoardLayout(composite, rootId) });
  const patches = await Promise.all(
    shapes.map(({ id }) => getPatchToFitText(arranged.shapeMap[id], docs[id], measureText)),
  );
  const fitted = getNextShapeComposite(arranged, {
    update: Object.fromEntries(shapes.map(({ id }, i) => [id, patches[i] ?? {}])),
  });
  const settled = getNextShapeComposite(fitted, { update: getNextBoardLayout(fitted, rootId) });
  return shapes.map((s) => settled.shapeMap[s.id]);
}

function getBaseAttributes(input: BoardStyleInput, findex: string) {
  return {
    id: generateUuid(),
    findex,
    fill: input.fill ? createFillStyle(parsePaint(input.fill)) : undefined,
    stroke: createStrokeStyle(getStrokePatch(input)),
  };
}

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
