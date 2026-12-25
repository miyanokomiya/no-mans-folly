import type { FillStyle, Shape, Size } from "../models";
import type { DocAttributes, DocDelta, DocOutput } from "../models/document";
import { getNextShapeComposite, type ShapeComposite } from "../composables/shapeComposite";
import {
  generateTableMeta,
  getPatchByApplyCellStyle,
  getPatchByDeleteLines,
  getPatchInfoByAddColumns,
  getPatchInfoByAddRows,
} from "../composables/shapeHandlers/tableHandler";
import { canHaveText, createShape, getCommonStruct, shouldResizeOnTextEdit } from "../shapes";
import { isLineShape, type LineShape } from "../shapes/line";
import type { RectangleShape } from "../shapes/rectangle";
import {
  generateTable,
  getCoordsBoundsInfo,
  getTableCoordsLocations,
  getTableShapeInfo,
  isTableShape,
  parseTableMeta,
  type TableColumn,
  type TableCoords,
  type TableRow,
  type TableShape,
  type TableShapeInfo,
} from "../shapes/table/table";
import { createBoxPadding, getPaddingRect } from "../utils/boxPadding";
import { colorToHex } from "../utils/color";
import { createFillStyle } from "../utils/fillStyle";
import { mapFilter } from "../utils/commons";
import { generateUuid } from "../utils/random";
import { createStrokeStyle } from "../utils/strokeStyle";
import { getStrokePatch, parsePaint, type StrokeInput } from "./style";
import {
  createDoc,
  findTextAttributes,
  getBlockAttributes,
  getCommonTextAttributes,
  getInlineAttributes,
  getPatchToFitText,
  getPlainText,
  getTextPatch,
  joinTextInput,
  type MeasureText,
  summarizeTextStyle,
  type TextInput,
  type TextPart,
  type TextStyleInput,
} from "./text";

const CELL_PADDING = createBoxPadding([6, 10, 6, 10]);
const MIN_CELL_SIZE = { width: 40, height: 24 };
/** Text wraps at this width unless the width of the column is specified. */
const MAX_AUTO_TEXT_WIDTH = 300;

export type TableCellStyleInput = TextStyleInput & { text?: TextInput; fill?: string };
/** null refers to an empty cell */
export type TableCellInput = string | TableCellStyleInput | null;

export type NewTableInput = StrokeInput & {
  ref: string;
  x?: number;
  y?: number;
  /** Title in the row merged across all columns */
  header?: string;
  /** Heading of each column */
  columns?: string[];
  rows: TableCellInput[][];
  columnWidths?: number[];
  columnAligns?: TextStyleInput["textAlign"][];
  fill?: string;
  headerFill?: string;
  headerTextColor?: string;
  fontSize?: number;
};

/**
 * All indexes refer to the table before the update.
 */
export type TableUpdateInput = {
  id: string;
  cells?: (TableCellStyleInput & { row: number; column: number })[];
  columnWidths?: { column: number; width: number }[];
  insertRows?: { before?: number; cells: TableCellInput[] }[];
  insertColumns?: { before?: number; cells: TableCellInput[] }[];
  deleteRows?: number[];
  deleteColumns?: number[];
};

type TableArea = { row: number; column: number; rowCount: number; columnCount: number };

export type TableSummary = {
  /** Merged cells have their text only at the top left. Others in the area are null. */
  rows: (string | null)[][];
  merged?: TableArea[];
  /** Colored cells. Latter ones are in front of former ones. */
  fills?: (TableArea & { fill: string })[];
  /** Cells whose text has two or more styles or a list */
  styledCells?: { row: number; column: number; textParts: TextPart[] }[];
};

type Docs = { [id: string]: DocOutput };

export async function createTable(
  input: NewTableInput,
  findex: string,
  nextFindex: () => string,
  measureText: MeasureText,
): Promise<{ table: TableShape; cells: Shape[]; docs: Docs }> {
  const columnCount = Math.max(input.columns?.length ?? 0, ...input.rows.map((r) => r.length));
  const headerStyle = {
    bold: true,
    textColor: input.headerTextColor,
    fill: input.headerFill,
    fontSize: input.fontSize,
  };
  const matrix: TableCellStyleInput[][] = [];
  if (input.header !== undefined) {
    matrix.push([...Array(columnCount)].map((_, i) => ({ ...headerStyle, text: i === 0 ? input.header : undefined })));
  }
  if (input.columns) {
    matrix.push([...Array(columnCount)].map((_, i) => ({ ...headerStyle, text: input.columns?.[i] })));
  }
  input.rows.forEach((row) => {
    matrix.push(
      [...Array(columnCount)].map((_, i) => ({ fontSize: input.fontSize, ...normalizeCellInput(row[i] ?? null) })),
    );
  });
  if (matrix.length * columnCount === 0) throw new Error(`Tables need one or more rows and columns: ${input.ref}`);

  let table = generateTable(matrix.length, columnCount, undefined, {
    id: generateUuid(),
    findex,
    p: { x: input.x ?? 0, y: input.y ?? 0 },
    fill: createFillStyle(input.fill ? parsePaint(input.fill) : undefined),
    stroke: createStrokeStyle(getStrokePatch(input)),
    ...(input.header !== undefined && columnCount > 1
      ? { m_header: { id: "m_header", a: ["r_0", "c_0"], b: ["r_0", `c_${columnCount - 1}`] } }
      : {}),
  }) as TableShape;
  input.columnWidths?.forEach((size, i) => {
    const key = `c_${i}` as const;
    if (table[key]) table[key] = { ...table[key], size };
  });

  const info = getTableShapeInfo(table)!;
  const docs: Docs = {};
  const cells: Shape[] = [];
  const fills: CellFill[] = [];
  matrix.forEach((row, r) => {
    row.forEach((cell, c) => {
      const coords: TableCoords = [info.rows[r].id, info.columns[c].id];
      if (cell.fill) fills.push([coords, cell.fill]);
      if (!joinTextInput(cell.text)) return;

      const shape = createCell(table, coords, nextFindex());
      const textAlign = r === 0 && input.header !== undefined ? "center" : (input.columnAligns?.[c] ?? "left");
      docs[shape.id] = createCellDoc(cell, { align: textAlign });
      cells.push(shape);
    });
  });
  table = { ...table, ...getPatchToFill(table, fills) };

  const fixedColumns = new Set(info.columns.filter((_, i) => input.columnWidths?.[i] !== undefined).map((c) => c.id));
  const texts = cells.map<CellText>((c) => [c, docs[c.id]]);
  table = { ...table, ...(await getPatchToFitTexts(table, texts, measureText, fixedColumns, MIN_CELL_SIZE)) };
  return { table, cells: cells.map((c) => ({ ...c, ...getCellRect(table, c) })), docs };
}

/**
 * The layout logic should be applied to returned values.
 */
export async function getTableUpdateInfo(
  shapeComposite: ShapeComposite,
  docMap: Docs,
  patchDoc: (id: string, delta: DocDelta) => DocOutput,
  nextFindex: () => string,
  measureText: MeasureText,
  input: TableUpdateInput,
): Promise<{
  add: Shape[];
  update: { [id: string]: Partial<Shape> };
  delete: string[];
  docPatch: { [id: string]: DocDelta };
}> {
  const src = shapeComposite.shapeMap[input.id];
  const srcInfo = src && isTableShape(src) ? getTableShapeInfo(src) : undefined;
  if (!srcInfo) throw new Error(`This shape isn't a table: ${input.id}`);

  const getRow = (i: number) => getLine(srcInfo.rows, i, "Row");
  const getColumn = (i: number) => getLine(srcInfo.columns, i, "Column");
  const deleteLineIds = [
    ...new Set([
      ...(input.deleteRows ?? []).map((i) => getRow(i).id),
      ...(input.deleteColumns ?? []).map((i) => getColumn(i).id),
    ]),
  ];

  let table = src as TableShape;
  const edits: [TableCoords, TableCellStyleInput, base?: DocAttributes][] = (input.cells ?? []).map(
    ({ row, column, ...cell }) => [[getRow(row).id, getColumn(column).id], cell],
  );

  input.insertColumns?.forEach(({ before, cells }) => {
    if (cells.length > srcInfo.rows.length) throw new Error(`The table has only ${srcInfo.rows.length} rows.`);
    const next = before === undefined ? undefined : getColumn(before);
    const { columns } = getTableShapeInfo(table)!;
    const coord = next ? columns.findIndex((c) => c.id === next.id) : columns.length;
    const id = `c_${generateUuid()}` as const;
    const patch = getPatchInfoByAddColumns(shapeComposite, table, coord, [
      { id, findex: "", size: MIN_CELL_SIZE.width },
    ]);
    table = { ...table, ...getPatchToExtendAreas(table, 1, coord, id), ...patch };
    cells.forEach((cell, i) => {
      edits.push([
        [srcInfo.rows[i].id, id],
        normalizeCellInput(cell),
        // Cells in the same row are likely to have the same style. e.g. headings
        getSampleStyle(cell, [srcInfo.rows[i].id, columns[Math.max(0, coord - 1)].id], ["size", "color", "bold"]),
      ]);
    });
  });

  input.insertRows?.forEach(({ before, cells }) => {
    if (cells.length > srcInfo.columns.length) throw new Error(`The table has only ${srcInfo.columns.length} columns.`);
    const next = before === undefined ? undefined : getRow(before);
    const { rows } = getTableShapeInfo(table)!;
    const coord = next ? rows.findIndex((r) => r.id === next.id) : rows.length;
    const id = `r_${generateUuid()}` as const;
    const patch = getPatchInfoByAddRows(shapeComposite, table, coord, [{ id, findex: "", size: MIN_CELL_SIZE.height }]);
    table = { ...table, ...getPatchToExtendAreas(table, 0, coord, id), ...patch };
    cells.forEach((cell, i) => {
      // The header is unlikely to be next to the end, so that the last row is the best sample.
      const sample = srcInfo.rows[before === undefined ? srcInfo.rows.length - 1 : before];
      const coords: TableCoords = [id, srcInfo.columns[i].id];
      const style = getSampleStyle(cell, [sample.id, srcInfo.columns[i].id], ["size", "color"]);
      edits.push([coords, normalizeCellInput(cell), style]);
    });
  });

  function getSampleStyle(cell: TableCellInput, sample: TableCoords, keys: (keyof DocAttributes)[]): DocAttributes {
    const shape = getCellContents(shapeComposite, src as TableShape, sample)[0];
    const doc = shape ? docMap[shape.id] : undefined;
    // This is the same manner as replacing text.
    const inline = Array.isArray(normalizeCellInput(cell).text)
      ? getCommonTextAttributes(doc)
      : findTextAttributes(doc);
    const attributes = { ...inline, align: doc?.at(-1)?.attributes?.align };
    return Object.fromEntries(
      [...keys, "align" as const].flatMap((key) => (attributes[key] ? [[key, attributes[key]]] : [])),
    );
  }

  input.columnWidths?.forEach(({ column, width }) => {
    const { id } = getColumn(column);
    table = { ...table, [id]: resizeLine(table[id]!, width) };
  });

  const info = getTableShapeInfo(table)!;
  const add: Shape[] = [];
  const update: { [id: string]: Partial<Shape> } = {};
  const docPatch: { [id: string]: DocDelta } = {};
  const editedIds = new Set<string>();
  const fills: CellFill[] = [];
  const editedKeys = new Set<string>();
  for (const [rawCoords, { fill, ...text }, base] of edits) {
    if (!fill && Object.values(text).every((v) => v === undefined)) continue;

    const coords = getIndexCoords(info, rawCoords);
    const key = generateTableMeta(coords);
    const position = getPosition(info, rawCoords);
    if (key !== generateTableMeta(rawCoords)) {
      if (!fill && !joinTextInput(text.text)) continue;
      throw new Error(
        `This cell is merged into the one at ${getPosition(info, coords)}: ${position}. Use null for merged cells of new rows and columns.`,
      );
    }
    if (editedKeys.has(key)) throw new Error(`This cell is updated more than once: ${position}`);
    editedKeys.add(key);
    if (fill) fills.push([coords, fill]);

    const contents = getCellContents(shapeComposite, table, coords);
    const target = contents.find((s) => canHaveText(getCommonStruct, s));
    if (target) {
      const delta = getTextPatch(target, docMap[target.id], text);
      if (!delta) continue;
      docPatch[target.id] = delta;
      editedIds.add(target.id);
      const patch = await getPatchToFitText(target, patchDoc(target.id, delta), measureText);
      if (patch) update[target.id] = patch;
    } else if (joinTextInput(text.text)) {
      if (contents.length > 0) throw new Error(`This cell has a shape that can't have text: ${position}`);
      const shape = createCell(table, coords, nextFindex());
      add.push(shape);
      docPatch[shape.id] = createCellDoc(text, { align: "left", ...base });
      editedIds.add(shape.id);
    }
  }
  table = { ...table, ...getPatchToFill(table, fills) };

  const deletedIds = new Set<string>();
  if (deleteLineIds.length > 0) {
    if ([info.rows, info.columns].some((lines) => lines.every((l) => deleteLineIds.includes(l.id)))) {
      throw new Error("Tables need one or more rows and columns. Delete the table itself instead.");
    }

    const next = getNextShapeComposite(shapeComposite, { add, update: { ...update, [src.id]: table } });
    const deleteInfo = getPatchByDeleteLines(next, table, deleteLineIds);
    deleteInfo.delete?.forEach((id) => {
      // Keep contents of the merged cell as long as a part of it remains. e.g. the header
      const [from, to] = getCellArea(info, next.shapeMap[id]);
      const [row, column] = [info.rows, info.columns].map((lines, i) =>
        lines.slice(from[i], to[i] + 1).find((l) => !deleteLineIds.includes(l.id)),
      );
      if (row && column)
        update[id] = { ...update[id], parentMeta: generateTableMeta([row.id, column.id] as TableCoords) };
      else deletedIds.add(id);
    });
    Object.entries(deleteInfo.update ?? {}).forEach(([id, patch]) => {
      if (id === src.id) table = { ...table, ...patch };
      else update[id] = { ...update[id], ...patch };
    });
  }

  // Unedited cells can need more space only when some columns get narrower.
  const narrowed = !!input.columnWidths?.length || !!input.deleteColumns?.length;
  const texts = [...getTableChildren(shapeComposite, src.id), ...add]
    .filter((s) => !deletedIds.has(s.id) && (narrowed || editedIds.has(s.id)))
    .map<CellText>((s) => [
      { ...s, ...update[s.id] },
      docPatch[s.id] ? patchDoc(s.id, docPatch[s.id]) : (docMap[s.id] ?? []),
    ]);
  const fixedColumns = new Set<string>(input.columnWidths?.map(({ column }) => getColumn(column).id));
  if (narrowed) {
    // Respect current widths of columns having no edited cells.
    const editedColumns = new Set(edits.map(([[, columnId]]) => columnId));
    getTableShapeInfo(table)!
      .columns.filter((c) => !editedColumns.has(c.id))
      .forEach((c) => fixedColumns.add(c.id));
  }
  table = { ...table, ...(await getPatchToFitTexts(table, texts, measureText, fixedColumns)) };

  return {
    add: add.filter((s) => !deletedIds.has(s.id)),
    update: { ...mapFilter(update, (_, id) => !deletedIds.has(id)), [src.id]: getTableDiff(src, table) },
    delete: [...deletedIds].filter((id) => shapeComposite.shapeMap[id]),
    docPatch: mapFilter(docPatch, (_, id) => !deletedIds.has(id)),
  };
}

function getPosition(info: TableShapeInfo, [rowId, columnId]: TableCoords): string {
  return `row ${info.rows.findIndex((r) => r.id === rowId)}, column ${info.columns.findIndex((c) => c.id === columnId)}`;
}

export function summarizeTable(shapeComposite: ShapeComposite, table: TableShape, docMap: Docs): TableSummary {
  const info = getTableShapeInfo(table);
  if (!info) return { rows: [] };

  const textMap = new Map<string, string[]>();
  const styledCells: TableSummary["styledCells"] = [];
  getTableChildren(shapeComposite, table.id).forEach((s) => {
    const text = getPlainText(docMap[s.id]);
    if (!text) return;
    const coords = getIndexCoords(info, parseTableMeta(s.parentMeta)!);
    const key = generateTableMeta(coords);
    textMap.set(key, [...(textMap.get(key) ?? []), text]);

    const style = summarizeTextStyle(docMap[s.id]);
    const textParts = "textParts" in style ? style.textParts : style.list ? [{ text, ...style }] : undefined;
    if (!textParts) return;
    const [row, column] = [info.rows, info.columns].map((lines, i) => lines.findIndex((l) => l.id === coords[i]));
    styledCells.push({ row, column, textParts });
  });
  const rows = info.rows.map((r) =>
    info.columns.map((c) => {
      const coords: TableCoords = [r.id, c.id];
      const key = generateTableMeta(coords);
      return key === generateTableMeta(getIndexCoords(info, coords)) ? (textMap.get(key)?.join(" ") ?? "") : null;
    }),
  );
  const toArea = ([a, b]: TableShapeInfo["mergeAreas"][number]["area"]): TableArea => ({
    row: a[0],
    column: a[1],
    rowCount: b[0] - a[0] + 1,
    columnCount: b[1] - a[1] + 1,
  });
  const merged = info.mergeAreas.map(({ area }) => toArea(area));
  const fills = info.fillStyles.flatMap(({ a, b, fill }) => {
    const bounds = getCoordsBoundsInfo(info, [a, b]);
    return bounds && fill
      ? [{ ...toArea(bounds.mergeArea), fill: fill.disabled ? "none" : colorToHex(fill.color) }]
      : [];
  });
  return {
    rows,
    merged: merged.length > 0 ? merged : undefined,
    fills: fills.length > 0 ? fills : undefined,
    styledCells: styledCells.length > 0 ? styledCells : undefined,
  };
}

/**
 * Returns true when the shape only has text of the cell.
 */
export function isPlainCell(shapeComposite: ShapeComposite, shape: Shape): boolean {
  if (!shapeComposite.isInTableCell(shape) || shape.type !== "rectangle" || !isFullSize(shape)) return false;
  const { fill, stroke } = shape as RectangleShape;
  return !!fill.disabled && !!stroke.disabled;
}

export function getTableRowOf(shapeComposite: ShapeComposite, cell: Shape): [TableShape, row: number] | undefined {
  if (!shapeComposite.isInTableCell(cell)) return;

  const table = shapeComposite.shapeMap[cell.parentId] as TableShape;
  const info = getTableShapeInfo(table);
  const coords = parseTableMeta(cell.parentMeta);
  if (!info || !coords) return;
  const [rowId] = getIndexCoords(info, coords);
  return [table, info.rows.findIndex((r) => r.id === rowId)];
}

/**
 * Connectors have to be attached to a cell to follow its row.
 * Returns shapes to add when the cells at both ends of the row are empty.
 */
export function createOuterCells(
  shapeComposite: ShapeComposite,
  table: TableShape,
  row: number,
  nextFindex: () => string,
): Shape[] {
  const info = getTableShapeInfo(table);
  if (!info) return [];

  const rowId = getLine(info.rows, row, "Row").id;
  const coordsMap = new Map(
    [info.columns[0], info.columns.at(-1)!].map((c) => {
      const coords = getIndexCoords(info, [rowId, c.id]);
      return [generateTableMeta(coords), coords];
    }),
  );
  return Array.from(coordsMap.values())
    .filter((coords) => getCellContents(shapeComposite, table, coords).length === 0)
    .map((coords) => createCell(table, coords, nextFindex()));
}

export function getOuterCell(
  shapeComposite: ShapeComposite,
  table: TableShape,
  row: number,
  side: "left" | "right",
): Shape | undefined {
  const info = getTableShapeInfo(table);
  if (!info) return;

  const coords: TableCoords = [getLine(info.rows, row, "Row").id, info.columns.at(side === "left" ? 0 : -1)!.id];
  const contents = getCellContents(shapeComposite, table, getIndexCoords(info, coords));
  // Other shapes put by the user don't always touch the edge of the table.
  return contents.length === 1 && isFullSize(contents[0]) ? contents[0] : undefined;
}

type RowConnection = { lineId: string; key: "pConnection" | "qConnection"; rowId: string; side: "left" | "right" };

/**
 * Returns connections attached to the left or right edge of the table via its cells.
 */
export function getRowConnections(shapeComposite: ShapeComposite, table: TableShape): RowConnection[] {
  const info = getTableShapeInfo(table);
  if (!info) return [];

  return shapeComposite.shapes.filter(isLineShape).flatMap((line) =>
    (["pConnection", "qConnection"] as const).flatMap<RowConnection>((key) => {
      const connection = line[key];
      const cell = connection && shapeComposite.shapeMap[connection.id];
      if (!cell || cell.parentId !== table.id || !isPlainCell(shapeComposite, cell)) return [];

      const [from, to] = getCellArea(info, cell);
      const base = { lineId: line.id, key, rowId: info.rows[from[0]].id };
      if (from[1] === 0 && connection.rate.x === 0) return [{ ...base, side: "left" }];
      if (to[1] === info.columns.length - 1 && connection.rate.x === 1) return [{ ...base, side: "right" }];
      return [];
    }),
  );
}

/**
 * Attaches connections to current outer cells.
 * They are no longer at the edge when columns are inserted or deleted there.
 */
export function getPatchInfoToRestoreRowConnections(
  shapeComposite: ShapeComposite,
  table: TableShape,
  connections: RowConnection[],
  nextFindex: () => string,
): { add: Shape[]; update: { [id: string]: Partial<LineShape> } } {
  const { rows } = getTableShapeInfo(table)!;
  const update: { [id: string]: Partial<LineShape> } = {};
  const add = new Map<string, Shape>();
  let current = shapeComposite;
  connections.forEach(({ lineId, key, rowId, side }) => {
    const row = rows.findIndex((r) => r.id === rowId);
    if (row === -1) return;

    current = getNextShapeComposite(current, { add: createOuterCells(current, table, row, nextFindex) });
    const cell = getOuterCell(current, table, row, side);
    if (!cell) return;
    if (!shapeComposite.shapeMap[cell.id]) add.set(cell.id, cell);
    update[lineId] = { ...update[lineId], [key]: { id: cell.id, rate: { x: side === "left" ? 0 : 1, y: 0.5 } } };
  });
  return { add: [...add.values()], update };
}

type CellFill = [coords: TableCoords, fill: string];
type CellText = [cell: Shape, doc: DocOutput];

function normalizeCellInput(cell: TableCellInput): TableCellStyleInput {
  return typeof cell === "string" ? { text: cell } : (cell ?? {});
}

function getLine<T>(lines: T[], index: number, name: string): T {
  const line = lines[index];
  if (!line) throw new Error(`${name} not found: ${index}. The table has ${lines.length}, and the first one is 0.`);
  return line;
}

function getIndexCoords(info: TableShapeInfo, coords: TableCoords): TableCoords {
  return getCoordsBoundsInfo(info, [coords])?.bounds[0] ?? coords;
}

function getTableChildren(shapeComposite: ShapeComposite, tableId: string): Shape[] {
  return (shapeComposite.mergedShapeTreeMap[tableId]?.children ?? [])
    .map((c) => shapeComposite.shapeMap[c.id])
    .filter((s) => shapeComposite.isInTableCell(s));
}

function getCellContents(shapeComposite: ShapeComposite, table: TableShape, coords: TableCoords): Shape[] {
  const info = getTableShapeInfo(table);
  if (!info) return [];
  const key = generateTableMeta(getIndexCoords(info, coords));
  return getTableChildren(shapeComposite, table.id).filter(
    (s) => generateTableMeta(getIndexCoords(info, parseTableMeta(s.parentMeta)!)) === key,
  );
}

function isFullSize(shape: Shape): boolean {
  return shape.lcH === 1 && shape.lcV === 1;
}

/**
 * This is equivalent to the one the app creates when the user double-clicks a cell.
 */
function createCell(table: TableShape, coords: TableCoords, findex: string): Shape {
  const shape = createShape<RectangleShape>(getCommonStruct, "rectangle", {
    id: generateUuid(),
    findex,
    parentId: table.id,
    parentMeta: generateTableMeta(coords),
    lcH: 1,
    lcV: 1,
    fill: createFillStyle({ disabled: true }),
    stroke: createStrokeStyle({ disabled: true }),
    textPadding: CELL_PADDING,
  });
  return { ...shape, ...getCellRect(table, shape) };
}

function getCellArea(info: TableShapeInfo, cell: Shape) {
  return getCoordsBoundsInfo(info, [parseTableMeta(cell.parentMeta)!])!.mergeArea;
}

function getCellRect(table: TableShape, cell: Shape): Pick<RectangleShape, "p" | "width" | "height"> {
  const info = getTableShapeInfo(table)!;
  const { rows, columns } = getTableCoordsLocations(info);
  const [[r0, c0], [r1, c1]] = getCellArea(info, cell);
  return {
    p: { x: table.p.x + columns[c0], y: table.p.y + rows[r0] },
    width: columns[c1 + 1] - columns[c0],
    height: rows[r1 + 1] - rows[r0],
  };
}

function createCellDoc(input: TableCellStyleInput, { align, ...base }: DocAttributes): DocOutput {
  const inline = { ...base, ...getInlineAttributes(input) };
  return createDoc(input.text ?? "", inline, { align, ...getBlockAttributes(input) });
}

function getPatchToFill(table: TableShape, fills: CellFill[]): Partial<TableShape> {
  const coordsByFill = new Map<string, TableCoords[]>();
  fills.forEach(([coords, fill]) => coordsByFill.set(fill, [...(coordsByFill.get(fill) ?? []), coords]));

  let current = table;
  let patch: Partial<TableShape> = {};
  coordsByFill.forEach((coordsList, fill) => {
    const value = { t: Date.now(), fill: createFillStyle(parsePaint(fill)) as FillStyle };
    patch = { ...patch, ...getPatchByApplyCellStyle(getTableShapeInfo(current)!, coordsList, value, generateUuid) };
    current = { ...table, ...patch };
  });
  return patch;
}

/**
 * Areas covering all lines should cover new ones at the edge as well.
 * e.g. the header merged across all columns
 */
function getPatchToExtendAreas(table: TableShape, axis: 0 | 1, coord: number, newId: string): Partial<TableShape> {
  const info = getTableShapeInfo(table)!;
  const lines = axis === 0 ? info.rows : info.columns;
  if (0 < coord && coord < lines.length) return {};
  // Avoid regarding the area as the one covering all rows when there's only one row.
  if (axis === 0 && lines.length === 1) return {};

  const areas = [...(axis === 1 ? info.merges : []), ...info.fillStyles, ...info.alignStyles];
  const key = coord === 0 ? "a" : "b";
  return toTablePatch(
    areas
      .filter((area) => area.a[axis] === lines[0].id && area.b[axis] === lines.at(-1)!.id)
      .map((area) => ({ ...area, [key]: area[key].map((id, i) => (i === axis ? newId : id)) })),
  );
}

function resizeLine<T extends { size: number; fit?: boolean; baseSize?: number }>(line: T, size: number): T {
  return line.fit ? { ...line, size, baseSize: size } : { ...line, size };
}

async function getCellSize(cell: Shape, doc: DocOutput, measureText: MeasureText, width?: number): Promise<Size> {
  const src = { x: 0, y: 0, width: 1000, height: 1000 };
  const inner = getPaddingRect((cell as RectangleShape).textPadding, src);
  const padding = { width: src.width - inner.width, height: src.height - inner.height };
  const maxWidth = width === undefined ? MAX_AUTO_TEXT_WIDTH : Math.max(1, width - padding.width);
  const size = await measureText(doc, maxWidth);
  return { width: Math.ceil(size.width + padding.width), height: Math.ceil(size.height + padding.height) };
}

type SpanSize = { from: number; to: number; size: number };

/**
 * Sizes of lines unlisted in "fixed" grow to accommodate all spans.
 */
function fitSizes(sizes: number[], spans: SpanSize[], fixed: boolean[] = []): number[] {
  const ret = sizes.concat();
  // Lines are stretched evenly for merged cells after single ones are settled.
  const sorted = spans.toSorted((a, b) => a.to - a.from - (b.to - b.from));
  sorted.forEach(({ from, to, size }) => {
    const lack = size - ret.slice(from, to + 1).reduce((n, v) => n + v, 0);
    const targets = ret.map((_, i) => i).filter((i) => from <= i && i <= to && !fixed[i]);
    if (lack > 0) targets.forEach((i) => (ret[i] += lack / targets.length));
  });
  return ret;
}

/**
 * Lines never shrink unless their minimum sizes are specified.
 */
async function getPatchToFitTexts(
  table: TableShape,
  texts: CellText[],
  measureText: MeasureText,
  fixedColumns: Set<string>,
  minSize?: Size,
): Promise<Partial<TableShape>> {
  const targets = texts.filter(([s]) => isFullSize(s) && !shouldResizeOnTextEdit(getCommonStruct, s));

  const info = getTableShapeInfo(table)!;
  const { rows, columns } = info;
  const fixed = columns.map((c) => fixedColumns.has(c.id));
  const widths = await Promise.all(
    targets.map<Promise<SpanSize>>(async ([s, doc]) => {
      const [[, from], [, to]] = getCellArea(info, s);
      return { from, to, size: (await getCellSize(s, doc, measureText)).width };
    }),
  );
  const srcWidths = columns.map((c, i) => (minSize && !fixed[i] ? minSize.width : c.size));
  const columnPatch = getPatchToResizeLines(columns, fitSizes(srcWidths, widths, fixed));

  const next = { ...table, ...columnPatch };
  const heights = await Promise.all(
    targets.map<Promise<SpanSize>>(async ([s, doc]) => {
      const [[from], [to]] = getCellArea(info, s);
      return { from, to, size: (await getCellSize(s, doc, measureText, getCellRect(next, s).width)).height };
    }),
  );
  const srcHeights = rows.map((r) => minSize?.height ?? r.size);
  return { ...columnPatch, ...getPatchToResizeLines(rows, fitSizes(srcHeights, heights)) };
}

function getPatchToResizeLines(lines: (TableRow | TableColumn)[], sizes: number[]): Partial<TableShape> {
  const resized = lines.map((l, i) => resizeLine(l, sizes[i])).filter((l, i) => l.size !== lines[i].size);
  return toTablePatch(resized);
}

function toTablePatch(items: { id: string }[]): Partial<TableShape> {
  return Object.fromEntries(items.map((item) => [item.id, item])) as object;
}

function getTableDiff(src: Shape, next: TableShape): Partial<TableShape> {
  const keys = new Set([...Object.keys(src), ...Object.keys(next)]) as Set<keyof TableShape>;
  const ret: Partial<TableShape> = {};
  keys.forEach((key) => {
    if ((src as TableShape)[key] !== next[key]) (ret as any)[key] = next[key];
  });
  return ret;
}
