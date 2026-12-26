import { describe, test, expect, vi } from "vitest";
import { newBoardEntitySelectedState } from "./boardEntitySelectedState";
import { createInitialAppCanvasStateContext } from "../../../../contexts/AppCanvasContext";
import { generateUuid } from "../../../../utils/random";
import { createStyleScheme } from "../../../../models/factories";
import { getNextShapeComposite, newShapeComposite } from "../../../shapeComposite";
import { createShape, getCommonStruct } from "../../../../shapes";
import { BoardCardShape } from "../../../../shapes/board/boardCard";
import { BoardColumnShape } from "../../../../shapes/board/boardColumn";
import { BoardRootShape } from "../../../../shapes/board/boardRoot";
import { duplicateShapes } from "../../../../shapes/utils/duplicator";
import { BoardHandler, generateBoardTemplate, newBoardHandler } from "../../../boardHandler";
import { newSingleSelectedState } from "../singleSelectedState";

describe("newBoardEntitySelectedState", () => {
  function getCtx() {
    return createInitialAppCanvasStateContext({
      getTimestamp: Date.now,
      generateUuid: generateUuid,
      getStyleScheme: () => createStyleScheme(),
    });
  }

  const board0 = createShape(getCommonStruct, "board_root", {
    id: "board0",
  });
  const column0 = createShape(getCommonStruct, "board_column", {
    id: "column0",
  });
  const lane0 = createShape(getCommonStruct, "board_lane", {
    id: "lane0",
  });
  const card0 = createShape<BoardCardShape>(getCommonStruct, "board_card", {
    id: "card0",
    parentId: board0.id,
    columnId: column0.id,
    laneId: lane0.id,
  });

  describe("onStart", () => {
    test("should translate to SingleSelectedState when the target column has invalid parent", () => {
      const ctx = getCtx();
      const shapeComposite = newShapeComposite({
        shapes: [column0, lane0, card0],
        getStruct: getCommonStruct,
      });
      ctx.getShapeComposite = () => shapeComposite;
      ctx.getLastSelectedShapeId = () => column0.id;
      const target = newBoardEntitySelectedState();
      const result = target.onStart?.(ctx);
      expect(result).toEqual(newSingleSelectedState);
    });

    test("should translate to SingleSelectedState when the target column has invalid parent", () => {
      const ctx = getCtx();
      const shapeComposite = newShapeComposite({
        shapes: [column0, lane0, card0],
        getStruct: getCommonStruct,
      });
      ctx.getShapeComposite = () => shapeComposite;
      ctx.getLastSelectedShapeId = () => lane0.id;
      const target = newBoardEntitySelectedState();
      const result = target.onStart?.(ctx);
      expect(result).toEqual(newSingleSelectedState);
    });

    test("should translate to SingleSelectedState when the target card has invalid parent", () => {
      const ctx = getCtx();
      const shapeComposite = newShapeComposite({
        shapes: [column0, card0],
        getStruct: getCommonStruct,
      });
      ctx.getShapeComposite = () => shapeComposite;
      ctx.getLastSelectedShapeId = () => card0.id;
      const target = newBoardEntitySelectedState();
      const result = target.onStart?.(ctx);
      expect(result).toEqual(newSingleSelectedState);
    });

    test("should translate to SingleSelectedState when the target card has invalid column", () => {
      const ctx = getCtx();
      const shapeComposite = newShapeComposite({
        shapes: [board0, card0],
        getStruct: getCommonStruct,
      });
      ctx.getShapeComposite = () => shapeComposite;
      ctx.getLastSelectedShapeId = () => card0.id;
      const target = newBoardEntitySelectedState();
      const result = target.onStart?.(ctx);
      expect(result).toEqual(newSingleSelectedState);
    });

    test("should stay the state when the target card has valid parent and column", () => {
      const ctx = getCtx();
      const shapeComposite = newShapeComposite({
        shapes: [board0, column0, card0],
        getStruct: getCommonStruct,
      });
      ctx.getShapeComposite = () => shapeComposite;
      ctx.getLastSelectedShapeId = () => card0.id;
      const target = newBoardEntitySelectedState();
      const result = target.onStart?.(ctx);
      expect(result).toEqual(undefined);
    });

    test("should stay the state when the target is a board root", () => {
      const ctx = getCtx();
      const shapeComposite = newShapeComposite({
        shapes: [board0, column0, card0],
        getStruct: getCommonStruct,
      });
      ctx.getShapeComposite = () => shapeComposite;
      ctx.getLastSelectedShapeId = () => board0.id;
      const target = newBoardEntitySelectedState();
      const result = target.onStart?.(ctx);
      expect(result).toEqual(undefined);
    });
  });

  describe("handleEvent: pointerdown on anchors of a duplicated board", () => {
    // Duplicated shapes are always put in front of others in the sheet.
    function getDuplicatedBoard() {
      let count = 0;
      const template = generateBoardTemplate({
        getShapeStruct: getCommonStruct,
        generateUuid: () => `src_${count++}`,
        createLastIndex: () => "a5",
      });
      const { shapes } = duplicateShapes(
        getCommonStruct,
        template.shapes,
        [],
        () => `dup_${count++}`,
        template.shapes[0].findex,
        new Set(),
      );
      return newShapeComposite({ shapes, getStruct: getCommonStruct });
    }

    test.each(["add_card", "add_column", "add_lane"] as const)("should add new entity at the end: %s", (type) => {
      const srcComposite = getDuplicatedBoard();
      const [root, column] = srcComposite.shapes as [BoardRootShape, BoardColumnShape];
      const point = {
        add_card: { x: column.p.x + column.width / 2, y: column.p.y + column.height },
        add_column: { x: root.p.x + root.width, y: root.p.y + root.titleHeight + 20 },
        add_lane: { x: root.p.x, y: column.p.y + column.titleHeight + 20 },
      }[type];

      const ctx = getCtx();
      ctx.getShapeComposite = () => srcComposite;
      ctx.getLastSelectedShapeId = () => root.id;
      const addShapes = vi.fn();
      ctx.addShapes = addShapes;
      const target = newBoardEntitySelectedState();
      target.onStart?.(ctx);
      target.handleEvent(ctx, {
        type: "pointerdown",
        data: { point, options: { button: 0, ctrl: false } },
      });

      expect(addShapes).toHaveBeenCalledTimes(1);
      const [added, , update] = addShapes.mock.calls[0];
      const nextComposite = getNextShapeComposite(srcComposite, { add: added, update });
      const next = newBoardHandler({ getShapeComposite: () => nextComposite, boardId: root.id });
      const src = newBoardHandler({ getShapeComposite: () => srcComposite, boardId: root.id });
      const getIds = (handler: BoardHandler) => ({
        add_column: Array.from(handler.columnMap.keys()),
        add_lane: Array.from(handler.laneMap.keys()),
        add_card: Array.from(handler.cardMap.keys()),
      });
      const expected = getIds(src);
      expected[type].push(added[0].id);
      expect(getIds(next)).toEqual(expected);
      expect(next.findexPatch).toEqual({});
    });
  });
});
