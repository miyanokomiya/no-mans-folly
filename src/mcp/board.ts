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
import { generateNKeysBetween } from "../utils/findex";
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
