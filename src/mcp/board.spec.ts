import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { generateBoardTemplate } from "../composables/boardHandler";
import type { Shape, Size } from "../models";
import type { DocOutput } from "../models/document";
import { createShape, getCommonStruct } from "../shapes";
import type { BoardCardShape } from "../shapes/board/boardCard";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { deleteShapesFromSheet, summarizeSheet, updateShapesInSheet } from "./sheetContent";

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
