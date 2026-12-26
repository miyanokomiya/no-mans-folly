import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { generateBoardTemplate, newBoardCardMovingHandler, newBoardHandler } from "../composables/boardHandler";
import { LOCAL_MCP_UPDATE_ORIGIN } from "../composables/realtime/localMcp";
import { newLocalMcpUndoManager } from "../composables/realtime/localMcpUndo";
import type { Shape, Size } from "../models";
import type { DocOutput } from "../models/document";
import { createShape, getCommonStruct } from "../shapes";
import type { BoardCardShape } from "../shapes/board/boardCard";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import type { NewBoardInput } from "./board";
import { addShapesToSheet, deleteShapesFromSheet, summarizeSheet, updateShapesInSheet } from "./sheetContent";

/**
 * Regards each letter as a square of 10.
 */
async function measureText(doc: DocOutput, maxWidth: number): Promise<Size> {
  const lines = doc
    .map((d) => d.insert)
    .join("")
    .slice(0, -1)
    .split("\n");
  const columns = Math.max(1, Math.floor(maxWidth / 10));
  return {
    width: Math.min(columns, Math.max(...lines.map((l) => l.length))) * 10,
    height: lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / columns)), 0) * 10,
  };
}

/**
 * "todo" has "card0" in "lane" and "card1" without any lane, "doing" has "card2", and "done" is empty.
 */
function setup() {
  const doc = new Y.Doc();
  const shapeStore = newShapeStore({ ydoc: doc });
  const ids = ["board", "todo", "doing", "done", "card0", "card1", "card2"];
  const template = generateBoardTemplate({
    getShapeStruct: getCommonStruct,
    generateUuid: () => ids.shift()!,
    createLastIndex: () => shapeStore.createLastIndex(),
  });
  const lane = createShape(getCommonStruct, "board_lane", { id: "lane", parentId: "board", findex: "a1V" });
  shapeStore.addEntities([...template.shapes, lane]);
  shapeStore.patchEntity("card0", { laneId: "lane" } as Partial<BoardCardShape>);
  newDocumentStore({ ydoc: doc }).patchDocs(template.docMap);

  const read = (id: string) => summarizeSheet(doc, 0, 100).shapes.find((s) => s.id === id);
  const update = (shapes: Parameters<typeof updateShapesInSheet>[2]["shapes"]) =>
    updateShapesInSheet(doc, measureText, { shapes });
  return { doc, shapeStore, read, update };
}

describe("boards", () => {
  test("should return the column and the lane of each card in order", () => {
    const { doc } = setup();
    const { shapes } = summarizeSheet(doc, 0, 100);
    expect(shapes.map((s) => [s.id, s.columnId, s.laneId])).toEqual([
      ["board", undefined, undefined],
      ["todo", undefined, undefined],
      ["doing", undefined, undefined],
      ["done", undefined, undefined],
      ["lane", undefined, undefined],
      ["card0", "todo", "lane"],
      ["card1", "todo", undefined],
      ["card2", "doing", undefined],
    ]);
  });

  test("should ignore columns and lanes that cards no longer belong to", () => {
    const { shapeStore, read } = setup();
    shapeStore.patchEntity("card0", { parentId: undefined });
    expect(read("card0")).toMatchObject({ columnId: undefined, laneId: undefined });
    shapeStore.patchEntity("card1", { laneId: "unknown" } as Partial<BoardCardShape>);
    expect(read("card1")).toMatchObject({ columnId: "todo", laneId: undefined });
  });

  test("should arrange the board and return its bounds when text of a card changes", async () => {
    const { read, update } = setup();
    await update([{ id: "todo", fill: "#ff0000" }]);
    const [board, card] = [read("board")!, read("card1")!];
    const res = await update([{ id: "card0", text: "a".repeat(1000) }]);
    const grown = res.shapes[0].bounds.height;
    expect(grown).toBeGreaterThan(300);
    expect(read("card1")!.bounds.y).toBeGreaterThan(card.bounds.y);
    expect(read("board")!.bounds.height).toBeGreaterThan(board.bounds.height);
    expect(res.movedBounds).toEqual({ board: read("board")!.bounds });
  });

  test("should move boards, but refuse to move what the board places", async () => {
    const { doc, shapeStore, read, update } = setup();
    await update([{ id: "board", x: 1000 }]);
    expect(read("board")!.bounds.x).toBe(1000);
    expect(read("todo")!.bounds.x).toBe(1030);

    const src = Y.encodeStateVector(doc);
    for (const id of ["todo", "lane", "card0"]) {
      await expect(update([{ id, x: 0 }])).rejects.toThrow("placed by their board");
      await expect(update([{ id, y: 0 }])).rejects.toThrow("placed by their board");
    }
    for (const id of ["board", "todo", "lane", "card0"]) {
      await expect(update([{ id, width: 500 }])).rejects.toThrow("The size of this shape");
    }
    expect(Y.encodeStateVector(doc)).toEqual(src);

    // Cards out of boards are free.
    shapeStore.patchEntity("card0", { parentId: undefined } as Partial<Shape>);
    await update([{ id: "card0", x: 5 }]);
    expect(read("card0")!.bounds.x).toBe(5);
  });

  test("should delete cards along with their column, and keep ones in deleted lanes", async () => {
    const { doc, read, update } = setup();
    await update([{ id: "todo", fill: "#ff0000" }]);
    const res0 = deleteShapesFromSheet(doc, ["lane"]);
    expect(res0.deletedIds).toEqual(["lane"]);
    expect(read("card0")).toMatchObject({ columnId: "todo", laneId: undefined });

    const res1 = deleteShapesFromSheet(doc, ["todo"]);
    expect(res1.deletedIds.sort()).toEqual(["card0", "card1", "todo"]);
    expect(res1.movedBounds).toEqual({ board: read("board")!.bounds });
    expect(read("doing")!.bounds.x).toBe(30);
  });
});

describe("creating boards", () => {
  const input: NewBoardInput = {
    ref: "b",
    x: 100,
    y: 200,
    title: "Release",
    fill: "#eeeeee",
    columns: [
      { ref: "todo", title: "To do" },
      { ref: "done", title: "Done", fill: "#00ff00" },
    ],
    lanes: [{ ref: "app", title: "App" }],
    cards: [
      { ref: "c0", column: "done", text: "zero" },
      { ref: "c1", column: "todo", lane: "app", text: "a".repeat(500), stroke: "#ff0000" },
      { ref: "c2", column: "todo", lane: "app", text: "two", bold: true, textAlign: "left" },
      { column: "todo", text: "three" },
    ],
  };

  function setupEmpty() {
    const doc = new Y.Doc();
    const shapeStore = newShapeStore({ ydoc: doc });
    const add = (arg: Parameters<typeof addShapesToSheet>[2]) => addShapesToSheet(doc, measureText, arg);
    return { doc, shapeStore, add };
  }

  test("should create a board with columns, lanes and cards in order", async () => {
    const { doc, add } = setupEmpty();
    const { shapeIds, boardBounds } = await add({ boards: [input] });
    const { shapes } = summarizeSheet(doc, 0, 100);
    const { b, todo, done, app, c0, c1, c2 } = shapeIds;
    expect(shapes.map((s) => [s.type, s.text, s.parentId, s.columnId, s.laneId])).toEqual([
      ["board_root", "Release", undefined, undefined, undefined],
      ["board_column", "To do", b, undefined, undefined],
      ["board_column", "Done", b, undefined, undefined],
      ["board_lane", "App", b, undefined, undefined],
      ["board_card", "zero", b, done, undefined],
      ["board_card", "a".repeat(500), b, todo, app],
      ["board_card", "two", b, todo, app],
      ["board_card", "three", b, todo, undefined],
    ]);
    expect(shapes.slice(0, 7).map((s) => s.id)).toEqual([b, todo, done, app, c0, c1, c2]);
    expect(shapes.map((s) => s.fill)).toEqual(["#eeeeee", "#ffffff", "#00ff00", ...Array(5).fill("#ffffff")]);
    expect(shapes[5].stroke).toBe("#ff0000");
    expect(shapes[6].bold).toBe(true);

    // Every shape having "ref" is returned.
    expect(Object.keys(boardBounds!)).toEqual(["b", "todo", "done", "app", "c0", "c1", "c2"]);
    expect(boardBounds).toEqual(
      Object.fromEntries(Object.entries(shapeIds).map(([ref, id]) => [ref, shapes.find((s) => s.id === id)!.bounds])),
    );
    expect(boardBounds!.b).toMatchObject({ x: 100, y: 200, width: 680 });
    expect(boardBounds!.c1).toMatchObject({ x: 150, width: 260 });
    expect(boardBounds!.c1.height).toBeGreaterThan(200);
    expect(boardBounds!.c2.y).toBe(boardBounds!.c1.y + boardBounds!.c1.height + 20);
  });

  test("should measure titles with the settled width", async () => {
    const { shapeStore, add } = setupEmpty();
    const title = "a".repeat(60);
    const { shapeIds } = await add({ boards: [{ ...input, title, lanes: [{ ref: "app", title }] }] });
    // These don't wrap because both are about 600 wide. New ones are narrower before the arrangement.
    expect(shapeStore.getEntity(shapeIds.b)).toMatchObject({ titleHeight: 40 });
    expect(shapeStore.getEntity(shapeIds.app)).toMatchObject({ titleHeight: 40 });
  });

  test("should let the app add entities and drag cards afterwards", async () => {
    const { shapeStore, add } = setupEmpty();
    const { shapeIds } = await add({
      shapes: [{ ref: "a", type: "rectangle", x: 0, y: 0, width: 10, height: 10 }],
      boards: [input],
    });
    const handler = newBoardHandler({ getShapeComposite: () => shapeStore.shapeComposite, boardId: shapeIds.b });
    expect([handler.columnMap.size, handler.laneMap.size, handler.cardMap.size]).toEqual([2, 1, 4]);
    const [column, lane, card] = [
      handler.generateNewColumnFindex(),
      handler.generateNewLaneFindex(),
      handler.generateNewCardFindex(),
    ];
    expect("a0" < column && column < "a1").toBe(true);
    expect("a1" < lane && lane < "a2").toBe(true);
    expect("a2" < card && card < "a3").toBe(true);

    const movingHandler = newBoardCardMovingHandler({
      getShapeComposite: () => shapeStore.shapeComposite,
      boardId: shapeIds.b,
      cardIds: [shapeIds.c0],
    });
    const { p } = shapeStore.getEntity(shapeIds.c2)!;
    expect(movingHandler.hitTest({ x: p.x + 10, y: p.y + 5 })).toMatchObject({
      columnId: shapeIds.todo,
      laneId: shapeIds.app,
      findexBetween: [shapeStore.getEntity(shapeIds.c1)!.findex, shapeStore.getEntity(shapeIds.c2)!.findex],
    });
  });

  test("should be undone and redone at once", async () => {
    const { add } = setupEmpty();
    const { update } = await add({ boards: [input] });
    const appDoc = new Y.Doc();
    const appShapeStore = newShapeStore({ ydoc: appDoc });
    const undoManager = newLocalMcpUndoManager([
      appShapeStore.getScope(),
      newDocumentStore({ ydoc: appDoc }).getScope(),
    ]);
    Y.applyUpdate(appDoc, update, LOCAL_MCP_UPDATE_ORIGIN);
    expect(appShapeStore.getEntities()).toHaveLength(8);
    undoManager.undo();
    expect(appShapeStore.getEntities()).toHaveLength(0);
    undoManager.redo();
    expect(appShapeStore.getEntities()).toHaveLength(8);
  });

  test("should connect cards, and place boards by layouts along with their content", async () => {
    const { doc, add } = setupEmpty();
    const { shapeIds, connectors, boardBounds } = await add({
      shapes: [{ ref: "a", type: "rectangle", width: 100, height: 50 }],
      boards: [{ ...input, x: undefined, y: undefined }],
      connectors: [{ from: "a", to: "c0" }],
      layouts: [{ ref: "l", x: 1000, y: 0, direction: "row", members: ["a", "b"] }],
    });
    expect(boardBounds!.b).toMatchObject({ x: 1120, y: 0 });
    expect(boardBounds!.todo).toMatchObject({ x: 1150, y: 70 });
    const line = summarizeSheet(doc, 0, 100).shapes.find((s) => s.id === connectors[0].id)!;
    expect([line.from, line.to]).toEqual([shapeIds.a, shapeIds.c0]);
    expect(line.path!.at(-1)!.x).toBeGreaterThanOrEqual(boardBounds!.c0.x - 0.01);
  });

  test("should throw and leave the doc as it is when the input is invalid", async () => {
    const { doc, shapeStore, add } = setupEmpty();
    const card = { column: "todo" };
    for (const [board, message] of [
      [{ ...input, columns: [], cards: [] }, "one or more columns"],
      [{ ...input, cards: [{ column: "app" }] }, "Column not found"],
      [{ ...input, cards: [{ ...card, lane: "todo" }] }, "Lane not found"],
      [{ ...input, cards: [{ ...card, ref: "todo" }] }, "must be unique"],
      [{ ...input, x: undefined }, "x and y are required"],
    ] as [NewBoardInput, string][]) {
      await expect(add({ boards: [board] })).rejects.toThrow(message);
    }
    await expect(add({ boards: [input], groups: [{ ref: "g", members: ["c0", "c1"] }] })).rejects.toThrow(
      "Groups need",
    );
    await expect(
      add({ boards: [input], layouts: [{ ref: "l", x: 0, y: 0, direction: "row", members: ["c0"] }] }),
    ).rejects.toThrow("the whole group, table, tree or board can");
    expect(shapeStore.getEntities()).toEqual([]);
    expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(new Y.Doc()));
  });
});
