import { describe, test, expect } from "vitest";
import {
  getEntityPatchByDelete,
  getPatchAfterLayouts,
  getPatchByLayouts,
  getPatchInfoByLayouts,
} from "./shapeLayoutHandler";
import { createShape, getCommonStruct } from "../shapes";
import { BoardCardShape } from "../shapes/board/boardCard";
import { newShapeComposite } from "./shapeComposite";
import { generateKeyBetween } from "../utils/findex";
import { LineShape } from "../shapes/line";
import { TextShape } from "../shapes/text";
import { RectangleShape } from "../shapes/rectangle";
import { Shape } from "../models";
import { patchPipe, toMap } from "../utils/commons";
import { AlignBoxShape } from "../shapes/align/alignBox";
import { TreeRootShape } from "../shapes/tree/treeRoot";
import { TreeNodeShape } from "../shapes/tree/treeNode";

describe("getEntityPatchByDelete", () => {
  test("should return entity patch to delete child shapes", () => {
    const root = createShape(getCommonStruct, "board_root", {
      id: "root",
      findex: generateKeyBetween(null, null),
    });
    const column0 = createShape(getCommonStruct, "board_column", {
      id: "column0",
      findex: generateKeyBetween(root.findex, null),
      parentId: root.id,
    });
    const shapeComposite = newShapeComposite({
      shapes: [root, column0],
      getStruct: getCommonStruct,
    });
    const result = getEntityPatchByDelete(shapeComposite, [root.id]);
    expect(result.delete).toEqual([root.id, column0.id]);
  });

  test("should return entity patch to clear relations to deleted shapes", () => {
    const rectangle = createShape(getCommonStruct, "rectangle", {
      id: "rectangle",
    });
    const line = createShape<LineShape>(getCommonStruct, "line", {
      id: "line",
      pConnection: { id: rectangle.id, rate: { x: 0, y: 0 } },
    });
    const shapeComposite = newShapeComposite({
      shapes: [rectangle, line],
      getStruct: getCommonStruct,
    });
    const result = getEntityPatchByDelete(shapeComposite, [rectangle.id]);
    expect(result.delete).toEqual([rectangle.id]);
    expect(result.update).toStrictEqual({
      [line.id]: { pConnection: undefined },
    });
  });

  test("should delete update when it's deleted", () => {
    const rectangle = createShape(getCommonStruct, "rectangle", {
      id: "rectangle",
    });
    const line = createShape(getCommonStruct, "line", {
      id: "line",
    });
    const shapeComposite = newShapeComposite({
      shapes: [rectangle, line],
      getStruct: getCommonStruct,
    });
    const result = getEntityPatchByDelete(shapeComposite, [rectangle.id], { [rectangle.id]: { findex: "aA" } });
    expect(result.delete).toEqual([rectangle.id]);
    expect(result.update).toStrictEqual({});
  });
});

describe("getPatchByLayouts", () => {
  test("error case: regard new shapes added by the patch", () => {
    const root = createShape(getCommonStruct, "board_root", {
      id: "root",
      findex: generateKeyBetween(null, null),
    });
    const column0 = createShape(getCommonStruct, "board_column", {
      id: "column0",
      findex: generateKeyBetween(root.findex, null),
      parentId: root.id,
    });
    const shapeComposite = newShapeComposite({
      shapes: [root, column0],
      getStruct: getCommonStruct,
    });

    const new_card = createShape<BoardCardShape>(getCommonStruct, "board_card", {
      id: "new_card",
      findex: generateKeyBetween(column0.findex, null),
      parentId: root.id,
      columnId: column0.id,
    });
    const result = getPatchByLayouts(shapeComposite, { add: [new_card] });
    expect(result[new_card.id]).toHaveProperty("p");
  });

  test("practical case: Preserve connection with line label", () => {
    const shape = createShape(getCommonStruct, "rectangle", {
      id: "shape",
    });
    const line = createShape<LineShape>(getCommonStruct, "line", {
      id: "line",
      p: { x: -100, y: 0 },
      q: { x: 100, y: 50 },
      qConnection: { id: shape.id, rate: { x: 0, y: 0.5 } },
    });
    const label = createShape<TextShape>(getCommonStruct, "text", {
      id: "text",
      p: { x: -55, y: 18 },
      lineAttached: 0.5,
      parentId: line.id,
      vAlign: "center",
      hAlign: "center",
    });
    const labelAttached = createShape(getCommonStruct, "rectangle", {
      id: "labelAttached",
      attachment: {
        id: label.id,
        to: { x: 0.5, y: 0.5 },
        anchor: { x: 0.5, y: 0.5 },
        rotationType: "absolute",
        rotation: 0,
      },
    });
    const shapeComposite = newShapeComposite({
      shapes: [shape, line, label, labelAttached],
      getStruct: getCommonStruct,
    });
    const result = getPatchByLayouts(shapeComposite, {
      update: {
        [shape.id]: { height: 200 } as Partial<RectangleShape>,
        [line.id]: { qConnection: { id: shape.id, rate: { x: 0, y: 0.25 } } } as Partial<LineShape>,
        [label.id]: { findex: "aA" },
      },
    });
    expect(result, "the label and its dep don't change").toEqual({
      [shape.id]: { height: 200 },
      [line.id]: { q: { x: 0, y: 50 }, qConnection: { id: shape.id, rate: { x: 0, y: 0.25 } } },
      [label.id]: { findex: "aA" },
      [labelAttached.id]: {},
    });
  });
});

describe("getPatchInfoByLayouts", () => {
  const root = createShape(getCommonStruct, "board_root", {
    id: "root",
    findex: generateKeyBetween(null, null),
  });
  const column0 = createShape(getCommonStruct, "board_column", {
    id: "column0",
    findex: generateKeyBetween(root.findex, null),
    parentId: root.id,
  });
  const column1 = createShape(getCommonStruct, "board_column", {
    id: "column1",
    findex: generateKeyBetween(root.findex, null),
    parentId: root.id,
  });
  const lane0 = createShape(getCommonStruct, "board_lane", {
    id: "lane0",
    findex: generateKeyBetween(column1.findex, null),
    parentId: root.id,
  });
  const card0 = createShape<BoardCardShape>(getCommonStruct, "board_card", {
    id: "card0",
    findex: generateKeyBetween(lane0.findex, null),
    parentId: root.id,
    columnId: column0.id,
  });

  test("should delete when a shape can't exist under the updated condition", () => {
    const shapeComposite = newShapeComposite({
      shapes: [root, column0, column1, card0, lane0],
      getStruct: getCommonStruct,
    });

    const result0 = getPatchInfoByLayouts(shapeComposite, { delete: [column0.id] });
    expect(result0.delete).toEqual([column0.id, card0.id]);

    const result1 = getPatchInfoByLayouts(shapeComposite, { delete: [column1.id] });
    expect(result1.delete).toEqual([column1.id]);

    const result2 = getPatchInfoByLayouts(shapeComposite, { delete: [card0.id] });
    expect(result2.delete).toEqual([card0.id]);
  });

  test("should keep cards that have already lost their column", () => {
    const shapeComposite = newShapeComposite({
      shapes: [root, column1, card0, lane0],
      getStruct: getCommonStruct,
    });
    expect(getPatchInfoByLayouts(shapeComposite, { delete: [lane0.id] }).delete).toEqual([lane0.id]);
    expect(getPatchInfoByLayouts(shapeComposite, { delete: [column1.id] }).delete).toEqual([column1.id]);
    expect(getPatchInfoByLayouts(shapeComposite, { delete: [card0.id] }).delete).toEqual([card0.id]);
  });

  test("should delete update when it's deleted", () => {
    const shapeComposite = newShapeComposite({
      shapes: [root, column0, card0],
      getStruct: getCommonStruct,
    });

    const result0 = getPatchInfoByLayouts(shapeComposite, {
      add: [lane0],
      delete: [card0.id, lane0.id],
      update: {
        [card0.id]: { findex: "Zz" },
      },
    });
    expect(result0.add).toEqual([]);
    expect(result0.delete).toEqual([card0.id, lane0.id]);
    expect(result0.update).not.toHaveProperty(card0.id);
  });

  test("should apply layout to newly added shapes", () => {
    const rect1 = createShape(getCommonStruct, "rectangle", {
      id: "rect1",
    });
    const line1 = createShape<LineShape>(getCommonStruct, "line", {
      id: "line1",
      qConnection: { id: rect1.id, rate: { x: 0.5, y: 0.5 } },
    });
    const shapeComposite = newShapeComposite({
      shapes: [rect1],
      getStruct: getCommonStruct,
    });

    const result0 = getPatchInfoByLayouts(shapeComposite, { add: [line1] });
    expect(result0.add).toEqual([{ ...line1, q: { x: 50, y: 50 } }]);
  });

  test("should apply line related layouts", () => {
    const rect1 = createShape(getCommonStruct, "rectangle", {
      id: "rect1",
    });
    const rect2 = createShape(getCommonStruct, "rectangle", {
      id: "rect2",
      p: { x: 100, y: 200 },
      attachment: {
        id: rect1.id,
        to: { x: 0.5, y: 0.5 },
        anchor: { x: 0.5, y: 0.5 },
        rotationType: "relative",
        rotation: 0,
      },
    });
    const shapeComposite = newShapeComposite({
      shapes: [rect1, rect2],
      getStruct: getCommonStruct,
    });

    const result0 = getPatchInfoByLayouts(shapeComposite, { update: { [rect1.id]: { p: { x: 10, y: 20 } } } });
    expect(result0.update).toEqual({
      [rect1.id]: { p: { x: 10, y: 20 } },
      [rect2.id]: { p: { x: 110, y: 220 } },
    });
  });

  test("bug fix: unconnected body vertices should move together when both the line and the shape move", () => {
    const rect1 = createShape(getCommonStruct, "rectangle", {
      id: "rect1",
    });
    const line1 = createShape<LineShape>(getCommonStruct, "line", {
      id: "line1",
      p: { x: 0, y: 0 },
      q: { x: 100, y: 100 },
      pConnection: { id: rect1.id, rate: { x: 0, y: 0 } },
      qConnection: { id: rect1.id, rate: { x: 1, y: 1 } },
      body: [{ p: { x: 100, y: 0 }, c: { id: rect1.id, rate: { x: 1, y: 0 } } }, { p: { x: 50, y: 150 } }],
      curves: [undefined, { c1: { x: 20, y: 0 }, c2: { x: 0, y: 20 } }, { c1: { x: 50, y: 0 }, c2: { x: 0, y: 50 } }],
    });
    const shapeComposite = newShapeComposite({
      shapes: [rect1, line1],
      getStruct: getCommonStruct,
    });
    const moveAffine: [number, number, number, number, number, number] = [1, 0, 0, 1, 10, 20];

    // Move both shapes
    const result0 = getPatchInfoByLayouts(shapeComposite, {
      update: {
        [rect1.id]: shapeComposite.transformShape(rect1, moveAffine),
        [line1.id]: shapeComposite.transformShape(line1, moveAffine),
      },
    });
    expect(result0.update?.[rect1.id]).toMatchObject({ p: { x: 10, y: 20 } });
    expect(result0.update?.[line1.id], "unconnected body vertex should move together").toMatchObject({
      p: { x: 10, y: 20 },
      q: { x: 110, y: 120 },
      body: [{ p: { x: 110, y: 20 }, c: { id: rect1.id, rate: { x: 1, y: 0 } } }, { p: { x: 60, y: 170 } }],
      curves: [
        undefined,
        { c1: { x: 30, y: 20 }, c2: { x: 10, y: 40 } },
        { c1: { x: 60, y: 20 }, c2: { x: 10, y: 70 } },
      ],
    });

    // Move the rectangle only
    const result1 = getPatchInfoByLayouts(shapeComposite, {
      update: {
        [rect1.id]: shapeComposite.transformShape(rect1, moveAffine),
      },
    });
    expect(result1.update?.[rect1.id]).toMatchObject({ p: { x: 10, y: 20 } });
    expect(result1.update?.[line1.id], "unconnected body vertex should stay in place").toMatchObject({
      p: { x: 10, y: 20 },
      q: { x: 110, y: 120 },
      body: [{ p: { x: 110, y: 20 }, c: { id: rect1.id, rate: { x: 1, y: 0 } } }, { p: { x: 50, y: 150 } }],
      curves: [undefined, { c1: { x: 30, y: 20 }, c2: { x: 0, y: 20 } }, { c1: { x: 50, y: 0 }, c2: { x: 10, y: 70 } }],
    });
  });

  test("bug fix: bezier control near connected tail should reflect the recalculated q position", () => {
    const rect1 = createShape(getCommonStruct, "rectangle", {
      id: "rect1",
    });
    const line1 = createShape<LineShape>(getCommonStruct, "line", {
      id: "line1",
      p: { x: 0, y: 0 },
      q: { x: 100, y: 50 },
      qConnection: { id: rect1.id, rate: { x: 1, y: 0.5 } },
      curves: [{ c1: { x: 10, y: 0 }, c2: { x: 90, y: 50 } }],
    });
    const shapeComposite = newShapeComposite({
      shapes: [rect1, line1],
      getStruct: getCommonStruct,
    });

    // Move rect1 by (10, 20) and line1 by (5, 10).
    // q is recalculated to (110, 70) due to qConnection on the moved rect1.
    // curves[0].c2 is near q and must follow the recalculated q, not the user-translated position.
    const result = getPatchInfoByLayouts(shapeComposite, {
      update: {
        [rect1.id]: shapeComposite.transformShape(rect1, [1, 0, 0, 1, 10, 20]),
        [line1.id]: shapeComposite.transformShape(line1, [1, 0, 0, 1, 5, 10]),
      },
    });
    expect(result.update?.[line1.id]).toMatchObject({
      p: { x: 5, y: 10 },
      q: { x: 110, y: 70 },
      curves: [{ c1: { x: 15, y: 10 }, c2: { x: 100, y: 70 } }],
    });
  });

  test("bug fix: lines within a group that is attached to a line with relative rotation get invalid positions", () => {
    const line1 = createShape<LineShape>(getCommonStruct, "line", {
      id: "line1",
      p: { x: 0, y: 0 },
      q: { x: 100, y: 0 },
    });
    const group = createShape(getCommonStruct, "group", {
      id: "group",
      attachment: {
        id: line1.id,
        to: { x: 0.5, y: 0 },
        anchor: { x: 0.5, y: 0.5 },
        rotationType: "relative",
        rotation: 0,
      },
    });
    const rect = createShape<RectangleShape>(getCommonStruct, "rectangle", {
      id: "rect",
      parentId: group.id,
      p: { x: 0, y: -50 },
      width: 100,
      height: 100,
    });
    const line2 = createShape<LineShape>(getCommonStruct, "line", {
      id: "line2",
      parentId: group.id,
      p: { x: 50, y: -50 },
      q: { x: 50, y: 50 },
    });
    const shapeComposite = newShapeComposite({
      shapes: [line1, group, rect, line2],
      getStruct: getCommonStruct,
    });

    const result = getPatchInfoByLayouts(shapeComposite, {
      update: {
        [line1.id]: { q: { x: 0, y: 100 } } as Partial<LineShape>,
      },
    });
    expect(result.update?.[line1.id]).toMatchObject({
      q: { x: 0, y: 100 },
    });
    expect(result.update?.[group.id]?.rotation).toBeCloseTo(Math.PI / 2);
    expect(result.update?.[group.id]?.p).toBeUndefined();
    expect(result.update?.[rect.id]?.rotation).toBeCloseTo(Math.PI / 2);
    expect(result.update?.[rect.id]?.p).toEqualPoint({ x: -50, y: 0 });
    expect(result.update?.[line2.id]?.rotation).toBeUndefined();
    expect(result.update?.[line2.id]?.p).toEqualPoint({ x: 50, y: 50 });
    expect((result.update?.[line2.id] as LineShape)?.q).toEqualPoint({ x: -50, y: 50 });
  });

  test("bug fix: the root and nodes of a tree in an align box should move together when they are added or grow", () => {
    const findexList = [0, 1, 2, 3, 4].reduce<string[]>((l) => [...l, generateKeyBetween(l.at(-1), null)], []);
    const align = createShape<AlignBoxShape>(getCommonStruct, "align_box", {
      id: "align",
      findex: findexList[0],
      direction: 0,
      baseWidth: undefined,
      baseHeight: undefined,
    });
    const rectangle = createShape<RectangleShape>(getCommonStruct, "rectangle", {
      id: "rectangle",
      findex: findexList[1],
      parentId: align.id,
      height: 100,
    });
    const root = createShape<TreeRootShape>(getCommonStruct, "tree_root", {
      id: "root",
      findex: findexList[2],
      parentId: align.id,
    });
    const [node0, node1] = ["node0", "node1"].map((id, i) =>
      createShape<TreeNodeShape>(getCommonStruct, "tree_node", {
        id,
        findex: findexList[3 + i],
        parentId: root.id,
        treeParentId: root.id,
      }),
    );
    const getY = (shapes: { [id: string]: Partial<Shape> }) => [root, node0, node1].map((s) => shapes[s.id].p?.y);

    const src = newShapeComposite({ shapes: [], getStruct: getCommonStruct });
    const added = getPatchInfoByLayouts(src, { add: [align, rectangle, root, node0, node1] }).add!;
    expect(getY(toMap(added))).toEqual([140, 100, 180]);

    const shapeComposite = newShapeComposite({ shapes: added, getStruct: getCommonStruct });
    const res = getPatchInfoByLayouts(shapeComposite, { update: { [node0.id]: { height: 150 } as Partial<Shape> } });
    expect(getY(patchPipe([() => res.update!], shapeComposite.shapeMap).result)).toEqual([190, 100, 280]);
  });

  test("should break lines of an align box based on the size expanded by its content", () => {
    const align = createShape<AlignBoxShape>(getCommonStruct, "align_box", { id: "align", width: 260 });
    const items = [300, 90, 90, 90].map((width, i) =>
      createShape<RectangleShape>(getCommonStruct, "rectangle", {
        id: `item${i}`,
        findex: `a${i}`,
        parentId: align.id,
        width,
      }),
    );
    const src = newShapeComposite({ shapes: [], getStruct: getCommonStruct });
    const added = getPatchInfoByLayouts(src, { add: [align, ...items] }).add!;
    expect(added.slice(1).map((s) => s.p)).toEqualPoints([
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 90, y: 100 },
      { x: 180, y: 100 },
    ]);

    const shapeComposite = newShapeComposite({ shapes: added, getStruct: getCommonStruct });
    const res = getPatchInfoByLayouts(shapeComposite, { update: { item1: { alpha: 0.5 } } });
    expect(res.update).toEqual({ item1: { alpha: 0.5 } });
  });
});

describe("getPatchAfterLayouts", () => {
  test("error case: regard new shapes added by the patch", () => {
    const root = createShape(getCommonStruct, "board_root", {
      id: "root",
      findex: generateKeyBetween(null, null),
    });
    const column0 = createShape(getCommonStruct, "board_column", {
      id: "column0",
      findex: generateKeyBetween(root.findex, null),
      parentId: root.id,
    });
    const shapeComposite = newShapeComposite({
      shapes: [root, column0],
      getStruct: getCommonStruct,
    });

    const new_card = createShape<BoardCardShape>(getCommonStruct, "board_card", {
      id: "new_card",
      findex: generateKeyBetween(column0.findex, null),
      parentId: root.id,
      columnId: column0.id,
    });
    const result = getPatchAfterLayouts(shapeComposite, { add: [new_card] });
    expect(result[new_card.id]).toBe(undefined);
  });
});
