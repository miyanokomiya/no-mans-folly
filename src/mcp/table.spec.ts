import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Shape, Size } from "../models";
import type { DocOutput } from "../models/document";
import { createShape, getCommonStruct } from "../shapes";
import { getLinePath, type LineShape } from "../shapes/line";
import type { RectangleShape } from "../shapes/rectangle";
import { getTableShapeInfo, type TableShape } from "../shapes/table/table";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { createFillStyle } from "../utils/fillStyle";
import {
  addShapesToSheet,
  deleteShapesFromSheet,
  hasSameTableSize,
  type NewConnectorInput,
  summarizeSheet,
  updateShapesInSheet,
  updateTableInSheet,
} from "./sheetContent";
import type { NewTableInput, TableUpdateInput } from "./table";

/**
 * Regards each letter as a square of its font size.
 */
async function measureText(doc: DocOutput, maxWidth: number): Promise<Size> {
  const size = doc[0].attributes?.size ?? 10;
  const lines = doc
    .map((d) => d.insert)
    .join("")
    .slice(0, -1)
    .split("\n");
  const columns = Math.floor(maxWidth / size);
  return {
    width: Math.min(columns, Math.max(...lines.map((l) => l.length))) * size,
    height: lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / columns)), 0) * size,
  };
}

const users: NewTableInput = {
  ref: "users",
  x: 100,
  y: 50,
  header: "users",
  rows: [
    ["PK", "id", "uuid"],
    ["FK", "team_id", "uuid"],
    [null, "name", ""],
  ],
};

async function setup(tables: NewTableInput[] = [users], connectors: NewConnectorInput[] = []) {
  const doc = new Y.Doc();
  const res = await addShapesToSheet(doc, measureText, { tables, connectors });
  return { doc, res, id: res.shapeIds[tables[0].ref] };
}

function update(doc: Y.Doc, input: TableUpdateInput) {
  return updateTableInSheet(doc, measureText, input);
}

function getShapes(ydoc: Y.Doc) {
  return newShapeStore({ ydoc }).shapeComposite;
}

function getTable(doc: Y.Doc, id: string) {
  return getShapes(doc).shapeMap[id] as TableShape;
}

function getLine(doc: Y.Doc, id: string) {
  return getShapes(doc).shapeMap[id] as LineShape;
}

function getCell(ydoc: Y.Doc, text: string): [RectangleShape, DocOutput] {
  const docMap = newDocumentStore({ ydoc }).getDocMap();
  const [id, doc] = Object.entries(docMap).find(([, d]) => d.map((v) => v.insert).join("") === `${text}\n`)!;
  return [getShapes(ydoc).shapeMap[id] as RectangleShape, doc];
}

function getSizes(doc: Y.Doc, id: string) {
  const info = getTableShapeInfo(getTable(doc, id))!;
  return { rows: info.rows.map((r) => r.size), columns: info.columns.map((c) => c.size) };
}

describe("tables of addShapesToSheet", () => {
  test("should fit rows and columns to the text and merge the header", async () => {
    const { doc, res, id } = await setup();
    expect(getSizes(doc, id)).toEqual({ rows: [24, 24, 24, 24], columns: [40, 90, 60] });
    expect(res.tableBounds).toEqual({ users: { x: 100, y: 50, width: 190, height: 96 } });

    const [header, headerDoc] = getCell(doc, "users");
    expect(header).toMatchObject({ p: { x: 100, y: 50 }, width: 190, height: 24, parentId: id });
    expect(headerDoc[0].attributes?.bold).toBe(true);
    expect(headerDoc.at(-1)?.attributes?.align).toBe("center");
    const [cell, cellDoc] = getCell(doc, "team_id");
    expect(cell).toMatchObject({ p: { x: 140, y: 98 }, width: 90, height: 24 });
    expect(cellDoc.at(-1)?.attributes?.align).toBe("left");
  });

  test("should regard plain cells as a part of the table when reading", async () => {
    const { doc, id } = await setup();
    const { total, shapes } = summarizeSheet(doc, 0, 100);
    expect(total).toBe(1);
    expect(shapes[0]).toMatchObject({
      id,
      type: "table",
      rows: [
        ["users", null, null],
        ["PK", "id", "uuid"],
        ["FK", "team_id", "uuid"],
        ["", "name", ""],
      ],
      merged: [{ row: 0, column: 0, rowCount: 1, columnCount: 3 }],
    });
  });

  test("should list shapes in cells unless they are plain", async () => {
    const { doc, id } = await setup();
    const [cell] = getCell(doc, "id");
    newShapeStore({ ydoc: doc }).patchEntity(cell.id, { fill: createFillStyle() } as Partial<Shape>);
    const { shapes } = summarizeSheet(doc, 0, 100);
    expect(shapes.map((s) => s.id)).toEqual([id, cell.id]);
    expect(shapes[0].rows?.[1]).toEqual(["PK", "id", "uuid"]);
  });

  test("should show headings and apply styles", async () => {
    const { doc, id } = await setup([
      {
        ref: "t",
        x: 0,
        y: 0,
        columns: ["a", "b"],
        rows: [["1", { text: "2", fill: "#00ff00", bold: true, textAlign: "center" }], ["3"]],
        headerFill: "#ff0000",
        headerTextColor: "#ffffff",
        columnWidths: [200],
        columnAligns: ["left", "right"],
      },
    ]);
    expect(getSizes(doc, id).columns).toEqual([200, 40]);
    const info = getTableShapeInfo(getTable(doc, id))!;
    expect(info.fillStyles).toHaveLength(2);
    expect(info.fillStyles.find((s) => s.fill?.color.r === 255)).toMatchObject({
      a: ["r_0", "c_0"],
      b: ["r_0", "c_1"],
    });
    expect(getCell(doc, "b")[1].at(-1)?.attributes?.align).toBe("right");
    const [, styled] = getCell(doc, "2");
    expect(styled[0].attributes?.bold).toBe(true);
    expect(styled.at(-1)?.attributes?.align).toBe("center");
  });

  test("should stretch columns for the long header and wrap long text", async () => {
    const { doc, id } = await setup([
      { ref: "t", x: 0, y: 0, header: "x".repeat(20), rows: [["1", "2"], ["y".repeat(45)]] },
    ]);
    // 300 is the max width of the text.
    expect(getSizes(doc, id)).toEqual({ rows: [24, 24, 32], columns: [320, 40] });

    const ret = await setup([{ ref: "t", x: 0, y: 0, header: "x".repeat(20), rows: [["1", "2"]] }]);
    expect(getSizes(ret.doc, ret.id).columns).toEqual([110, 110]);
  });

  test("should throw an error when the table has no cells", async () => {
    await expect(setup([{ ref: "t", x: 0, y: 0, rows: [] }])).rejects.toThrow("one or more rows");
    await expect(setup([{ ref: "t", x: 0, y: 0, rows: [[]] }])).rejects.toThrow("one or more rows");
  });

  test("should move and delete the table along with its cells", async () => {
    const { doc, id } = await setup();
    await updateShapesInSheet(doc, measureText, { shapes: [{ id, x: 200, y: 150 }] });
    expect(getCell(doc, "team_id")[0].p).toEqualPoint({ x: 240, y: 198 });

    deleteShapesFromSheet(doc, [id]);
    expect(getShapes(doc).shapes).toHaveLength(0);
  });
});

describe("connectors attached to rows", () => {
  const teams: NewTableInput = { ref: "teams", x: 500, y: 50, header: "teams", rows: [["PK", "id", "uuid"]] };
  const connector: NewConnectorInput = { from: "users", fromRow: 2, to: "teams", toRow: 1, route: "elbow" };

  test("should connect facing sides of rows and report them", async () => {
    const { doc, res, id } = await setup([users, teams], [connector]);
    const line = getLine(doc, res.connectors[0].id);
    expect(line.p).toEqualPoint({ x: 290, y: 110 });
    expect(line.q).toEqualPoint({ x: 500, y: 86 });
    expect(summarizeSheet(doc, 0, 100).shapes.at(-1)).toMatchObject({
      from: id,
      fromRow: 2,
      to: res.shapeIds.teams,
      toRow: 1,
    });
  });

  test("should follow the row when others are inserted, deleted or stretched above it", async () => {
    const { doc, res, id } = await setup([users, teams], [connector]);
    const lineId = res.connectors[0].id;
    await update(doc, { id, insertRows: [{ before: 1, cells: ["", "added", "text"] }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 290, y: 134 });
    expect(summarizeSheet(doc, 0, 100).shapes.at(-1)?.fromRow).toBe(3);

    await update(doc, { id, deleteRows: [1, 2] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 290, y: 86 });

    await update(doc, { id, cells: [{ row: 0, column: 0, text: "a\nb\nc" }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 290, y: 104 });
  });

  test("should stay at the edge when columns are inserted or deleted there", async () => {
    const { doc, res, id } = await setup([users, teams], [connector]);
    const lineId = res.connectors[0].id;
    await update(doc, { id, insertColumns: [{ cells: [null, "1", "", "3"] }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 330, y: 110 });

    await update(doc, { id, deleteColumns: [2, 3], insertRows: [{ before: 1, cells: ["a"] }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 230, y: 134 });
    expect(summarizeSheet(doc, 0, 100).shapes.at(-1)).toMatchObject({ from: id, fromRow: 3 });
  });

  test.each([
    ["short", [{ before: 2, cells: ["a"] }], [2]],
    ["long".repeat(20), [], []],
    ["long", [{ before: 2, cells: ["a"] }], []],
    ["long".repeat(20), [{ before: 2, cells: ["a"] }], [2]],
  ])("should derive the route of self connectors from the latest table %#", async (text, insertRows, deleteRows) => {
    const { doc, res, id } = await setup(
      [users],
      [{ from: "users", fromRow: 1, to: "users", toRow: 3, route: "elbow" }],
    );
    const { bounds } = await update(doc, { id, insertColumns: [{ cells: [null, text] }], insertRows, deleteRows });
    const line = getLine(doc, res.connectors[0].id);
    getLinePath(line).forEach((p) => expect(p.x).toBeGreaterThanOrEqual(bounds.x + bounds.width));
  });

  test("should report connectors detached by deleting their row", async () => {
    const { doc, res, id } = await setup([users, teams], [connector]);
    const lineId = res.connectors[0].id;
    const updated = await update(doc, { id, deleteRows: [1] });
    expect(updated.connectors.map((c) => c.id)).toEqual([lineId]);
    expect(updated.connectors[0].path[0]).toEqualPoint({ x: 290, y: 86 });
    expect(updated.detachedConnectorIds).toBe(undefined);

    const deleted = await update(doc, { id, deleteRows: [1] });
    expect(deleted.connectors).toEqual([]);
    expect(deleted.detachedConnectorIds).toEqual([lineId]);
  });

  test("should create only necessary blank cells", async () => {
    const { doc, res } = await setup([users, teams], [{ ...connector, fromRow: 3 }]);
    const line = getLine(doc, res.connectors[0].id);
    expect(line.p).toEqualPoint({ x: 290, y: 134 });
    // 1 header and 7 filled cells, 1 blank cell for "users", 1 header and 3 cells for "teams"
    const { shapes } = getShapes(doc);
    expect(shapes.filter((s) => s.type === "rectangle")).toHaveLength(1 + 7 + 1 + 1 + 3);
    expect(summarizeSheet(doc, 0, 100).total).toBe(3);
  });

  test("should go around the same side when tables overlap horizontally or are the same", async () => {
    const { doc, res } = await setup(
      [users, { ...teams, x: 120, y: 400 }],
      [connector, { from: "users", fromRow: 2, to: "users", toRow: 1, route: "elbow" }],
    );
    const lines = res.connectors.map((c) => getLine(doc, c.id));
    expect(lines[0].p.x).toBeCloseTo(290);
    expect(lines[0].q.x).toBeCloseTo(120 + 140);
    expect(lines[1].p).toEqualPoint({ x: 290, y: 110 });
    expect(lines[1].q).toEqualPoint({ x: 290, y: 86 });
    getLinePath(lines[1]).forEach((p) => expect(p.x).toBeGreaterThanOrEqual(290));
  });

  test("should be able to change the row and the side of the current connector", async () => {
    const { doc, res, id } = await setup([users, teams], [connector]);
    const lineId = res.connectors[0].id;
    await updateShapesInSheet(doc, measureText, { connectors: [{ id: lineId, fromRow: 3 }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 290, y: 134 });

    await updateShapesInSheet(doc, measureText, { connectors: [{ id: lineId, fromSide: "left" }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 100, y: 134 });
    expect(summarizeSheet(doc, 0, 100).shapes.at(-1)).toMatchObject({ from: id, fromRow: 3 });

    await updateShapesInSheet(doc, measureText, { connectors: [{ id: lineId, endHead: "none" }] });
    expect(getLine(doc, lineId).p).toEqualPoint({ x: 100, y: 134 });
  });

  test("should throw errors when the row isn't available", async () => {
    await expect(setup([users, teams], [{ ...connector, fromRow: 4 }])).rejects.toThrow("Row not found: 4");
    await expect(setup([users, teams], [{ ...connector, fromSide: "top" }])).rejects.toThrow("left and right");
    await expect(setup([users], [{ from: "users", fromRow: 1, to: "users", toRow: 1 }])).rejects.toThrow(
      "two different",
    );
    await expect(setup([users], [{ from: { x: 0, y: 0 }, fromRow: 1, to: "users" }])).rejects.toThrow(
      "only for tables",
    );
  });
});

describe("updateTableInSheet", () => {
  test("should update existing cells, and create ones for blank cells", async () => {
    const { doc, id } = await setup();
    const res = await update(doc, {
      id,
      cells: [
        { row: 1, column: 1, text: "long_long_id" },
        { row: 3, column: 2, text: "text", textColor: "#ff0000" },
        { row: 3, column: 1, fill: "#00ff00" },
      ],
    });
    expect(res.rows).toEqual([
      ["users", null, null],
      ["PK", "long_long_id", "uuid"],
      ["FK", "team_id", "uuid"],
      ["", "name", "text"],
    ]);
    expect(res.bounds).toEqual({ x: 100, y: 50, width: 40 + 140 + 60, height: 96 });
    expect(getCell(doc, "text")[0]).toMatchObject({ p: { x: 280, y: 122 }, width: 60, height: 24 });
    expect(getTableShapeInfo(getTable(doc, id))!.fillStyles).toHaveLength(1);
  });

  test("should regard indexes as ones before the update", async () => {
    const { doc, id } = await setup();
    const res = await update(doc, {
      id,
      cells: [{ row: 3, column: 1, text: "nickname" }],
      insertRows: [{ before: 2, cells: ["", "a"] }, { before: 2, cells: ["", "b"] }, { cells: ["", "z", "text"] }],
      deleteRows: [1],
    });
    expect(res.rows).toEqual([
      ["users", null, null],
      ["", "a", ""],
      ["", "b", ""],
      ["FK", "team_id", "uuid"],
      ["", "nickname", ""],
      ["", "z", "text"],
    ]);
    expect(hasSameTableSize(doc, id, res.rows)).toBe(true);
    expect(hasSameTableSize(doc, id, res.rows.slice(1))).toBe(false);
  });

  test("should extend the header when columns are inserted at the edge", async () => {
    const { doc, id } = await setup([{ ...users, headerFill: "#ff0000" }]);
    const res = await update(doc, {
      id,
      insertColumns: [{ before: 0, cells: [null, "1", "2", "3"] }, { cells: [null, "x", "y"] }],
    });
    expect(res.rows).toEqual([
      ["users", null, null, null, null],
      ["1", "PK", "id", "uuid", "x"],
      ["2", "FK", "team_id", "uuid", "y"],
      ["3", "", "name", "", ""],
    ]);
    expect(res.merged).toEqual([{ row: 0, column: 0, rowCount: 1, columnCount: 5 }]);
    expect(getCell(doc, "users")[0].width).toBe(res.bounds.width);
    const info = getTableShapeInfo(getTable(doc, id))!;
    expect(info.fillStyles[0]).toMatchObject({ a: ["r_0", info.columns[0].id], b: ["r_0", info.columns[4].id] });
  });

  test("should inherit text styles of neighboring cells", async () => {
    const { doc, id } = await setup([
      { ref: "t", x: 0, y: 0, columns: ["a"], rows: [[{ text: "b", textColor: "#ff0000", fontSize: 20, bold: true }]] },
    ]);
    await update(doc, { id, insertRows: [{ cells: ["row"] }], insertColumns: [{ cells: ["head", "column"] }] });
    const [src] = getCell(doc, "b")[1];
    expect(getCell(doc, "row")[1][0].attributes).toEqual({ color: src.attributes?.color, size: 20 });
    expect(getCell(doc, "column")[1][0].attributes).toEqual(src.attributes);
    expect(getCell(doc, "head")[1][0].attributes).toEqual({ bold: true });
  });

  test("should inherit only styles in common when new cells have parts", async () => {
    const text = [{ text: "Title\n", bold: true, fontSize: 20 }, "description"];
    const { doc, id } = await setup([{ ref: "t", x: 0, y: 0, rows: [[{ text, textColor: "#ff0000" }]] }]);
    const res = await update(doc, { id, insertRows: [{ cells: [{ text }] }], insertColumns: [{ cells: [{ text }] }] });
    const textParts = [
      { text: "Title\n", bold: true, fontSize: 20, textColor: "#ff0000" },
      { text: "description", textColor: "#ff0000" },
    ];
    expect(res.styledCells?.map((c) => c.textParts)).toEqual([textParts, textParts, textParts]);
  });

  test("should add, update and report cells having two or more styles or a list", async () => {
    const { doc, id } = await setup([
      {
        ref: "t",
        x: 0,
        y: 0,
        header: "users",
        rows: [["a", { text: ["id ", { text: "PK", bold: true }] }, { text: [""] }]],
      },
    ]);
    const first = { row: 1, column: 1, textParts: [{ text: "id " }, { text: "PK", bold: true }] };
    const table = summarizeSheet(doc, 0, 10).shapes.find((s) => s.id === id)!;
    expect(table).toMatchObject({
      rows: [
        ["users", null, null],
        ["a", "id PK", ""],
      ],
      styledCells: [first],
    });

    const text = [{ text: "b", underline: true }, "c"];
    const res = await update(doc, {
      id,
      cells: [{ row: 1, column: 0, text }],
      insertRows: [{ cells: ["d", { text }] }],
    });
    expect(res.rows).toEqual([
      ["users", null, null],
      ["bc", "id PK", ""],
      ["d", "bc", ""],
    ]);
    const textParts = [{ text: "b", underline: true }, { text: "c" }];
    expect(res.styledCells).toHaveLength(3);
    expect(res.styledCells).toEqual(
      expect.arrayContaining([first, { row: 1, column: 0, textParts }, { row: 2, column: 1, textParts }]),
    );

    const listed = await update(doc, { id, cells: [{ row: 1, column: 2, text: "e\nf", list: "bullet" }] });
    expect(listed.styledCells).toContainEqual({ row: 1, column: 2, textParts: [{ text: "e\nf", list: "bullet" }] });
  });

  test("should report colored cells", async () => {
    const { doc, id } = await setup([{ ...users, headerFill: "#ff0000" }]);
    const res = await update(doc, { id, cells: [{ row: 1, column: 2, fill: "#00ff00" }] });
    expect(res.fills).toEqual([
      { row: 0, column: 0, rowCount: 1, columnCount: 3, fill: "#ff0000" },
      { row: 1, column: 2, rowCount: 1, columnCount: 1, fill: "#00ff00" },
    ]);
  });

  test("should keep the header when the first or last column is deleted", async () => {
    const { doc, id } = await setup();
    const res = await update(doc, { id, deleteColumns: [0, 2] });
    expect(res.rows).toEqual([["users"], ["id"], ["team_id"], ["name"]]);
    expect(getCell(doc, "users")[0].width).toBe(90);
    // 1 table, 1 header and 3 cells
    expect(getShapes(doc).shapes).toHaveLength(5);
  });

  test("should wrap text when columns get narrower", async () => {
    const { doc, id } = await setup();
    await update(doc, { id, columnWidths: [{ column: 1, width: 60 }] });
    expect(getSizes(doc, id)).toEqual({ rows: [24, 24, 32, 24], columns: [40, 60, 60] });
  });

  test("should throw errors when the input is invalid", async () => {
    const { doc, id } = await setup();
    const deleteAll = update(doc, { id, deleteRows: [0, 1, 2, 3] });
    await expect(deleteAll).rejects.toThrow("Delete the table itself");
    await expect(update(doc, { id, deleteRows: [4] })).rejects.toThrow("Row not found: 4");
    const merged = update(doc, { id, cells: [{ row: 0, column: 1, text: "a" }] });
    await expect(merged).rejects.toThrow("merged into the one at row 0, column 0: row 0, column 1");
    const cell = { row: 1, column: 1, text: "a" };
    await expect(update(doc, { id, cells: [cell, cell] })).rejects.toThrow("more than once");
    await expect(update(doc, { id, insertRows: [{ cells: ["", "", "", ""] }] })).rejects.toThrow("only 3 columns");
    await expect(update(doc, { id: getCell(doc, "id")[0].id })).rejects.toThrow("isn't a table");
  });

  test("should respect locked shapes", async () => {
    const { doc, id } = await setup();
    const store = newShapeStore({ ydoc: doc });
    store.patchEntity(getCell(doc, "id")[0].id, { locked: true });
    await expect(update(doc, { id, cells: [{ row: 1, column: 1, text: "a" }] })).rejects.toThrow("locked");
    await expect(update(doc, { id, deleteRows: [1] })).rejects.toThrow("locked");
    const move = updateShapesInSheet(doc, measureText, { shapes: [{ id, x: 0 }] });
    await expect(move).rejects.toThrow("locked");
    store.patchEntity(id, { locked: true });
    await expect(update(doc, { id, deleteRows: [3] })).rejects.toThrow("locked");

    // Filled cells are available without changing the table.
    const from = { x: 500, y: 0 };
    await addShapesToSheet(doc, measureText, { connectors: [{ from, to: id, toRow: 1, toSide: "left" }] });
    const blank = addShapesToSheet(doc, measureText, { connectors: [{ from, to: id, toRow: 3 }] });
    await expect(blank).rejects.toThrow("locked");
  });

  test("should throw an error when the cell has a shape unable to have text", async () => {
    const { doc, id } = await setup();
    const [cell] = getCell(doc, "id");
    const store = newShapeStore({ ydoc: doc });
    const { parentId, parentMeta, findex, p } = cell;
    store.deleteEntities([cell.id]);
    store.addEntity(createShape(getCommonStruct, "image", { id: "image", parentId, parentMeta, findex, p }));
    await expect(update(doc, { id, cells: [{ row: 1, column: 1, text: "a" }] })).rejects.toThrow("can't have text");
  });
});
