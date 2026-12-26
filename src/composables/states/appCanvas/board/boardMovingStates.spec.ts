import { describe, test, expect, vi } from "vitest";
import { IVec2 } from "okageo";
import { createInitialAppCanvasStateContext } from "../../../../contexts/AppCanvasContext";
import { createStyleScheme } from "../../../../models/factories";
import { createShape, getCommonStruct } from "../../../../shapes";
import { RectangleShape } from "../../../../shapes/rectangle";
import { BoardCardShape } from "../../../../shapes/board/boardCard";
import { getNextBoardLayout, newBoardHandler } from "../../../boardHandler";
import { getNextShapeComposite, newShapeComposite, ShapeComposite } from "../../../shapeComposite";
import { AppCanvasState } from "../core";
import { newBoardCardMovingState } from "./boardCardMovingState";
import { newBoardColumnMovingState } from "./boardColumnMovingState";
import { newBoardLaneMovingState } from "./boardLaneMovingState";

describe("moving entities of a duplicated board", () => {
  // Duplicated shapes are always put in front of others in the sheet.
  function getDuplicatedBoard(): ShapeComposite {
    const parentId = "root";
    const card = { parentId, columnId: "column0" };
    const composite = newShapeComposite({
      shapes: [
        createShape(getCommonStruct, "board_root", { id: parentId, findex: "a5" }),
        createShape(getCommonStruct, "board_column", { id: "column0", findex: "a6", parentId }),
        createShape(getCommonStruct, "board_column", { id: "column1", findex: "a7", parentId }),
        createShape(getCommonStruct, "board_lane", { id: "lane0", findex: "a8", parentId }),
        createShape(getCommonStruct, "board_lane", { id: "lane1", findex: "a9", parentId }),
        createShape<BoardCardShape>(getCommonStruct, "board_card", { id: "card0", findex: "aA", ...card }),
        createShape<BoardCardShape>(getCommonStruct, "board_card", { id: "card1", findex: "aB", ...card }),
      ],
      getStruct: getCommonStruct,
    });
    return getNextShapeComposite(composite, { update: getNextBoardLayout(composite, parentId) });
  }

  function drag(shapeComposite: ShapeComposite, state: AppCanvasState, id: string, current: IVec2) {
    const ctx = createInitialAppCanvasStateContext({
      getTimestamp: Date.now,
      generateUuid: () => "id",
      getStyleScheme: createStyleScheme,
    });
    const patchShapes = vi.fn();
    ctx.getShapeComposite = () => shapeComposite;
    ctx.getSelectedShapeIdMap = () => ({ [id]: true });
    ctx.patchShapes = patchShapes;

    const start = { x: 0, y: 0 };
    state.onStart?.(ctx);
    state.handleEvent(ctx, { type: "pointermove", data: { start, startAbs: start, current, scale: 1 } });
    state.handleEvent(ctx, { type: "pointerup", data: { point: current, options: { button: 0, ctrl: false } } });
    expect(patchShapes).toHaveBeenCalledTimes(1);

    const next = getNextShapeComposite(shapeComposite, { update: patchShapes.mock.calls[0][0] });
    return newBoardHandler({ getShapeComposite: () => next, boardId: "root" });
  }

  test.each([
    ["card", () => newBoardCardMovingState({ boardId: "root" })],
    ["column", newBoardColumnMovingState],
    ["lane", newBoardLaneMovingState],
  ] as const)("should move the first one to the last: %s", (type, getState) => {
    const shapeComposite = getDuplicatedBoard();
    const last = shapeComposite.shapeMap[`${type}1`] as RectangleShape;
    const handler = drag(shapeComposite, getState(), `${type}0`, {
      x: last.p.x + last.width - 2,
      y: last.p.y + last.height - 2,
    });

    const expected = { card: ["card0", "card1"], column: ["column0", "column1"], lane: ["lane0", "lane1"] };
    expected[type].reverse();
    expect(Array.from(handler.cardMap.keys())).toEqual(expected.card);
    expect(Array.from(handler.columnMap.keys())).toEqual(expected.column);
    expect(Array.from(handler.laneMap.keys())).toEqual(expected.lane);
    expect(handler.findexPatch).toEqual({});
  });
});
