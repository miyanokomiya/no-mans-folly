import { type IRectangle, type IVec2, getDistance, getRectCenter, isCrossSegAndSeg, isSame } from "okageo";
import type { ConnectionPoint, LineHead, Shape } from "../models";
import type { ShapeComposite } from "../composables/shapeComposite";
import { isLineSnappableShape } from "../composables/lineSnapping";
import { createShape, getCommonStruct, getIntersectedOutlines, updateCommonStyle } from "../shapes";
import { getRelativePointOn, isLineShape, type LineShape } from "../shapes/line";
import { isTableShape, type TableShape } from "../shapes/table/table";
import { patchPosition, type TextShape } from "../shapes/text";
import { getLabelMargin } from "../shapes/utils/lineLabel";
import { getRectPoints, type ISegment, isPointOnRectangle } from "../utils/geometry";
import { createStrokeStyle } from "../utils/strokeStyle";
import { getLabeledIcon } from "./icon";
import { getStrokePatch, type StrokeInput } from "./style";
import { getOuterCell, getTableRowOf, isPlainCell } from "./table";

export const CONNECTOR_HEADS = {
  none: undefined,
  arrow: "closed_filled",
  open_arrow: "open",
  hollow_arrow: "closed_blank",
  dot: "dot_filled",
  diamond: "diamond_filled",
  hollow_diamond: "diamond_blank",
  er_one: "er_one",
  er_many: "er_many",
  er_one_only: "er_one_only",
  er_zero_or_one: "er_zero_one",
  er_one_or_many: "er_one_many",
  er_zero_or_many: "er_zero_many",
} as const;
export type ConnectorHeadName = keyof typeof CONNECTOR_HEADS;

export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Side = (typeof SIDES)[number];

/**
 * Alignments of a label to its anchor on the line.
 */
const LABEL_PLACEMENTS = {
  on: { hAlign: "center", vAlign: "center" },
  above: { hAlign: "center", vAlign: "bottom" },
  below: { hAlign: "center", vAlign: "top" },
  left: { hAlign: "right", vAlign: "center" },
  right: { hAlign: "left", vAlign: "center" },
} as const satisfies { [name: string]: Pick<TextShape, "hAlign" | "vAlign"> };
export type LabelPlacement = keyof typeof LABEL_PLACEMENTS;
export const LABEL_PLACEMENT_NAMES = Object.keys(LABEL_PLACEMENTS) as [LabelPlacement, ...LabelPlacement[]];

export type ConnectorInput = StrokeInput & {
  /** Shape or point */
  from?: string | IVec2;
  to?: string | IVec2;
  fromSide?: Side;
  toSide?: Side;
  /** Ratio on the side */
  fromPosition?: number;
  toPosition?: number;
  /** Row of the table. The connector follows the row. */
  fromRow?: number;
  toRow?: number;
  points?: IVec2[];
  route?: "straight" | "elbow";
  startHead?: ConnectorHeadName;
  endHead?: ConnectorHeadName;
};

type ConnectorEnd = { target: Shape; row?: number; /** Only for icons */ label?: Shape } | { point: IVec2 };

export function createConnector(
  shapeComposite: ShapeComposite,
  input: ConnectorInput,
  src: { id: string; findex: string },
  resolveTarget: (key: string) => Shape | undefined,
): LineShape {
  const line = createShape<LineShape>(getCommonStruct, "line", {
    ...src,
    stroke: createStrokeStyle({ width: 2, lineCap: "round", ...getStrokePatch(input) }),
    qHead: createHead("arrow"),
  });
  return { ...line, ...getConnectorPatch(shapeComposite, line, input, resolveTarget) };
}

/**
 * Vertices connected to shapes aren't always settled by this patch.
 * They should be adjusted by the layout logic afterwards.
 */
export function getConnectorPatch(
  shapeComposite: ShapeComposite,
  line: LineShape,
  input: ConnectorInput,
  resolveTarget: (key: string) => Shape | undefined = (key) => shapeComposite.shapeMap[key],
): Partial<LineShape> {
  const stroke = getStrokePatch(input);
  const ret: Partial<LineShape> = stroke ? { ...updateCommonStyle(getCommonStruct, line, { stroke }) } : {};
  if (input.startHead) ret.pHead = createHead(input.startHead);
  if (input.endHead) ret.qHead = createHead(input.endHead);

  const elbow = input.route ? input.route === "elbow" : line.lineType === "elbow";
  const routeChanged = elbow !== (line.lineType === "elbow");
  if (routeChanged) {
    ret.lineType = elbow ? "elbow" : undefined;
    // Inner vertices depend on the line type.
    ret.body = undefined;
    ret.curves = undefined;
  }
  if (input.points) {
    if (elbow && input.points.length > 0) throw new Error(`"points" are available only for straight connectors.`);
    ret.body = input.points.length > 0 ? input.points.map((p) => ({ p })) : undefined;
    ret.curves = undefined;
  }

  const from = getConnectorEnd(shapeComposite, input.from, input.fromRow, line.pConnection, line.p, resolveTarget);
  const to = getConnectorEnd(shapeComposite, input.to, input.toRow, line.qConnection, line.q, resolveTarget);
  const body = "body" in ret ? ret.body : line.body;
  const { fromSide = isSameTarget(from, to) ? input.toSide : undefined } = input;
  const { toSide = isSameTarget(from, to) ? input.fromSide : undefined } = input;
  if (isSameEnd(from, to, { ...input, fromSide, toSide }) && (!body || elbow)) {
    throw new Error(
      "Connector must connect two different shapes or points. Specify different sides or positions to connect a shape to itself.",
    );
  }

  // Elbow connectors look better when they are attached to the center of the side.
  const shouldFix = (c?: ConnectionPoint) => elbow && (routeChanged || !!input.from || !!input.to) && !!c?.optimized;
  if (
    input.from ||
    fromSide ||
    input.fromPosition !== undefined ||
    input.fromRow !== undefined ||
    shouldFix(line.pConnection)
  ) {
    const opposite = !elbow && body?.[0] ? { point: body[0].p } : to;
    const [p, c] = connect(shapeComposite, from, opposite, elbow, fromSide, input.fromPosition);
    ret.p = p;
    ret.pConnection = c;
  }
  if (
    input.to ||
    toSide ||
    input.toPosition !== undefined ||
    input.toRow !== undefined ||
    shouldFix(line.qConnection)
  ) {
    const lastPoint = body?.at(-1);
    const opposite = !elbow && lastPoint ? { point: lastPoint.p } : from;
    const [q, c] = connect(shapeComposite, to, opposite, elbow, toSide, input.toPosition);
    ret.q = q;
    ret.qConnection = c;
  }
  return ret;
}

function getConnectorEnd(
  shapeComposite: ShapeComposite,
  input: string | IVec2 | undefined,
  row: number | undefined,
  current: ConnectionPoint | undefined,
  currentPoint: IVec2,
  resolveTarget: (key: string) => Shape | undefined,
): ConnectorEnd {
  if (typeof input === "object") {
    if (row !== undefined) throw new Error("Rows are available only for tables.");
    return { point: input };
  }

  const target = input ? resolveTarget(input) : current && shapeComposite.shapeMap[current.id];
  // Plain cells represent rows of their table.
  const currentRow = !input && target && isPlainCell(shapeComposite, target) && getTableRowOf(shapeComposite, target);
  if (row !== undefined) {
    const table = currentRow ? currentRow[0] : target;
    if (!table || !isTableShape(table)) throw new Error(`Rows are available only for tables: ${input ?? table?.id}`);
    return { target: table, row };
  }
  if (currentRow) return { target: currentRow[0], row: currentRow[1] };
  const icon = target && getLabeledIcon(shapeComposite, target.id);
  if (icon) return { target: icon.image, label: icon.label };
  if (!input) return target ? { target } : { point: currentPoint };
  if (!target) throw new Error(`Connector target not found: ${input}`);
  if (isLineShape(target)) throw new Error(`Connectors can't be connected to lines: ${input}`);
  if (!isLineSnappableShape(shapeComposite, target)) {
    throw new Error(`Connectors can't be connected to groups and labels. Specify a shape in the group: ${input}`);
  }
  return { target };
}

function isSameTarget(a: ConnectorEnd, b: ConnectorEnd): boolean {
  return "target" in a && "target" in b && a.target.id === b.target.id;
}

function isSameEnd(
  a: ConnectorEnd,
  b: ConnectorEnd,
  input: Pick<ConnectorInput, "fromSide" | "toSide" | "fromPosition" | "toPosition">,
): boolean {
  if ("point" in a && "point" in b) return isSame(a.point, b.point);
  if (!isSameTarget(a, b)) return false;
  if ("target" in a && "target" in b && a.row !== b.row) return false;
  return input.fromSide === input.toSide && (input.fromPosition ?? 0.5) === (input.toPosition ?? 0.5);
}

function connect(
  shapeComposite: ShapeComposite,
  end: ConnectorEnd,
  opposite: ConnectorEnd,
  elbow: boolean,
  side?: Side,
  position?: number,
): [IVec2, ConnectionPoint | undefined] {
  if ("point" in end) {
    if (side || position !== undefined) throw new Error("Sides and positions are available only for connected shapes.");
    return [end.point, undefined];
  }

  const { target, row, label } = end;
  const rect = shapeComposite.getWrapperRect(target);
  const getOppositeRect = () =>
    "target" in opposite ? shapeComposite.getWrapperRect(opposite.target) : { ...opposite.point, width: 0, height: 0 };

  if (row !== undefined) {
    if (side === "top" || side === "bottom" || position !== undefined) {
      throw new Error("Only left and right sides are available for rows, and positions aren't.");
    }
    const cellSide = side ?? getFacingSideOfRow(rect, getOppositeRect());
    const cell = getOuterCell(shapeComposite, target as TableShape, row, cellSide);
    if (!cell) throw new Error(`The ${cellSide} end of this row has other shapes: ${row}. Use the other side instead.`);
    const p = getPointOnSide(cell, shapeComposite.getWrapperRect(cell), cellSide, 0.5);
    return [p, { id: cell.id, rate: shapeComposite.getLocationRateOnShape(cell, p) }];
  }

  if (!side && position === undefined && !elbow) {
    const path: ISegment = [getRectCenter(rect), getRectCenter(getOppositeRect())];
    // Avoid crossing the label of the icon.
    const shape = label && isCrossing(path, shapeComposite.getWrapperRect(label)) ? label : target;
    const center = getRectCenter(shapeComposite.getWrapperRect(shape));
    // The layout logic optimizes this.
    return [center, { id: shape.id, rate: { x: 0.5, y: 0.5 }, optimized: true }];
  }

  const attachedSide = side ?? getFacingSide(rect, getOppositeRect());
  const shape = label && attachedSide === "bottom" ? label : target;
  const p = getPointOnSide(shape, shapeComposite.getWrapperRect(shape), attachedSide, position ?? 0.5);
  return [p, { id: shape.id, rate: shapeComposite.getLocationRateOnShape(shape, p) }];
}

/**
 * Returns the patch to attach the ends to the icon or its label again, depending on which of them the line crosses.
 * Only ends without explicit sides are the targets.
 */
export function getPatchToAvoidIconLabels(
  shapeComposite: ShapeComposite,
  line: LineShape,
): Partial<LineShape> | undefined {
  if (line.lineType === "elbow" || line.curves?.some((c) => c)) return;

  const resolveTarget = (id: string) => shapeComposite.shapeMap[id];
  const from = getConnectorEnd(shapeComposite, undefined, undefined, line.pConnection, line.p, resolveTarget);
  const to = getConnectorEnd(shapeComposite, undefined, undefined, line.qConnection, line.q, resolveTarget);
  const [first, last] = [line.body?.[0], line.body?.at(-1)];
  const ret: Partial<LineShape> = {};
  if (line.pConnection?.optimized && "label" in from) {
    const [p, c] = connect(shapeComposite, from, first ? { point: first.p } : to, false);
    if (c?.id !== line.pConnection.id) Object.assign(ret, { p, pConnection: c });
  }
  if (line.qConnection?.optimized && "label" in to) {
    const [q, c] = connect(shapeComposite, to, last ? { point: last.p } : from, false);
    if (c?.id !== line.qConnection.id) Object.assign(ret, { q, qConnection: c });
  }
  return Object.keys(ret).length > 0 ? ret : undefined;
}

function isCrossing([a, b]: ISegment, rect: IRectangle): boolean {
  if (isPointOnRectangle(rect, a) || isPointOnRectangle(rect, b)) return true;
  const [p0, p1, p2, p3] = getRectPoints(rect);
  return [
    [p0, p2],
    [p1, p3],
  ].some((diagonal) => isCrossSegAndSeg([a, b], diagonal as ISegment));
}

/**
 * Returns the side of "rect" facing to "opposite" across the larger gap.
 */
function getFacingSide(rect: IRectangle, opposite: IRectangle): Side {
  const [c, oc] = [getRectCenter(rect), getRectCenter(opposite)];
  const gapX = Math.abs(oc.x - c.x) - (rect.width + opposite.width) / 2;
  const gapY = Math.abs(oc.y - c.y) - (rect.height + opposite.height) / 2;
  if (gapX >= gapY) return c.x <= oc.x ? "right" : "left";
  return c.y <= oc.y ? "bottom" : "top";
}

/**
 * Returns "right" when both overlap horizontally, so that the connector goes around them on the same side.
 */
function getFacingSideOfRow(rect: IRectangle, opposite: IRectangle): "left" | "right" {
  return opposite.x + opposite.width <= rect.x ? "left" : "right";
}

function getPointOnSide(shape: Shape, rect: IRectangle, side: Side, position: number): IVec2 {
  const horizontal = side === "top" || side === "bottom";
  const x = rect.x + rect.width * position;
  const y = rect.y + rect.height * position;
  const edges: [IVec2, IVec2] = horizontal
    ? [
        { x, y: rect.y },
        { x, y: rect.y + rect.height },
      ]
    : [
        { x: rect.x, y },
        { x: rect.x + rect.width, y },
      ];
  const [from, to] = side === "top" || side === "left" ? edges : [edges[1], edges[0]];

  // The outline doesn't always touch the bounds. e.g. slopes of a triangle
  const margin = { x: horizontal ? 0 : Math.sign(from.x - to.x), y: horizontal ? Math.sign(from.y - to.y) : 0 };
  const outside = { x: from.x + margin.x, y: from.y + margin.y };
  const intersections = getIntersectedOutlines(getCommonStruct, shape, outside, to) ?? [];
  return (
    intersections.reduce<IVec2 | undefined>(
      (a, b) => (a && getDistance(a, outside) <= getDistance(b, outside) ? a : b),
      undefined,
    ) ?? from
  );
}

function createHead(head: ConnectorHeadName): LineHead | undefined {
  const type = CONNECTOR_HEADS[head];
  return type ? { type } : undefined;
}

export function getHeadName(head?: LineHead): string {
  if (!head) return "none";
  return Object.entries(CONNECTOR_HEADS).find(([, type]) => type === head.type)?.[0] ?? head.type;
}

export function getLabelAttributes(
  line: LineShape,
  position = 0.5,
  placement: LabelPlacement = "on",
): Partial<TextShape> {
  return { parentId: line.id, lineAttached: position, ...LABEL_PLACEMENTS[placement] };
}

/**
 * "label" should already fit its content.
 */
export function placeLabel(line: LineShape, label: TextShape): TextShape {
  const anchor = getRelativePointOn(line, label.lineAttached ?? 0.5);
  return { ...label, ...patchPosition(label, anchor, getLabelMargin(line)) };
}
