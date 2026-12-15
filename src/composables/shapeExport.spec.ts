import { describe, test, expect } from "vitest";
import { getExportParamsForSelectedRange, getExportParamsForSelectedShapes } from "./shapeExport";
import { newShapeComposite } from "./shapeComposite";
import { createShape, getCommonStruct } from "../shapes";
import { RectangleShape } from "../shapes/rectangle";
import { FrameAlignGroupShape } from "../shapes/frameGroups/frameAlignGroup";
import { createStrokeStyle } from "../utils/strokeStyle";

describe("getExportParamsForSelectedShapes", () => {
  test("should exclude shapes with noExport property", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "rectangle", { id: "shape1" }),
        createShape(getCommonStruct, "group", { id: "shape2", noExport: true }),
        createShape(getCommonStruct, "rectangle", { id: "shape3" }),
        createShape(getCommonStruct, "rectangle", { id: "shape4", parentId: "shape2" }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedShapes(
      shapeComposite,
      shapeComposite.shapes.map((s) => s.id),
    );
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape1");
    expect(targetShapeComposite.shapeMap).not.toHaveProperty("shape2");
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape3");
    expect(
      targetShapeComposite.shapeMap,
      "all children in no-export parents should be ignored regardless of their own property",
    ).not.toHaveProperty("shape4");

    // When withMeta is true, ignore noExport property.
    const { targetShapeComposite: targetShapeComposite2 } = getExportParamsForSelectedShapes(
      shapeComposite,
      shapeComposite.shapes.map((s) => s.id),
      true,
    );
    expect(targetShapeComposite2.shapeMap).toHaveProperty("shape2");
    expect(targetShapeComposite2.shapeMap).toHaveProperty("shape4");
  });

  test("should exclude shapes with noExport property for calculating the target area", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "shape1",
          p: { x: 0, y: 0 },
          width: 10,
          height: 10,
          stroke: createStrokeStyle({ disabled: true }),
        }),
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "shape2",
          p: { x: 10, y: 10 },
          width: 10,
          height: 10,
          noExport: true,
          stroke: createStrokeStyle({ disabled: true }),
        }),
      ],
    });

    const { range } = getExportParamsForSelectedShapes(
      shapeComposite,
      shapeComposite.shapes.map((s) => s.id),
    );
    expect(range).toEqualRect({ x: 0, y: 0, width: 10, height: 10 });
  });

  test("should include shapes on target frames but shouldn't include them into range source", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape<RectangleShape>(getCommonStruct, "frame", {
          id: "frame",
          p: { x: 0, y: 0 },
          width: 100,
          height: 100,
          stroke: createStrokeStyle({ disabled: true }),
        }),
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "shape1",
          p: { x: 10, y: 10 },
          width: 10,
          height: 10,
        }),
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "shape2",
          p: { x: 95, y: -5 },
          width: 10,
          height: 10,
        }),
      ],
    });

    const { targetShapeComposite, range } = getExportParamsForSelectedShapes(shapeComposite, [
      shapeComposite.shapes[0].id,
    ]);
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape1");
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape2");
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape2");
    expect(range).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  describe("noExport frames", () => {
    const getShapes = (frameAttrs: { noExport?: boolean } = {}) => [
      createShape<RectangleShape>(getCommonStruct, "frame", {
        id: "frame",
        p: { x: 0, y: 0 },
        width: 100,
        height: 100,
        stroke: createStrokeStyle({ disabled: true }),
        ...frameAttrs,
      }),
      createShape<RectangleShape>(getCommonStruct, "rectangle", {
        id: "shape1",
        p: { x: 10, y: 10 },
        width: 10,
        height: 10,
        stroke: createStrokeStyle({ disabled: true }),
      }),
      createShape<RectangleShape>(getCommonStruct, "rectangle", {
        id: "shape2",
        p: { x: 20, y: 20 },
        width: 10,
        height: 10,
        noExport: true,
        stroke: createStrokeStyle({ disabled: true }),
      }),
    ];

    test("should exclude only the frame and use its bounds as the range", () => {
      const shapeComposite = newShapeComposite({
        getStruct: getCommonStruct,
        shapes: getShapes({ noExport: true }),
      });

      const { targetShapeComposite, range } = getExportParamsForSelectedShapes(shapeComposite, ["frame"]);
      expect(targetShapeComposite.shapeMap).not.toHaveProperty("frame");
      expect(targetShapeComposite.shapeMap).toHaveProperty("shape1");
      expect(targetShapeComposite.shapeMap, "noExport shapes on the frame are still excluded").not.toHaveProperty(
        "shape2",
      );
      expect(range).toEqual({ x: 0, y: 0, width: 100, height: 100 });

      const { targetShapeComposite: withMeta } = getExportParamsForSelectedShapes(shapeComposite, ["frame"], true);
      expect(withMeta.shapeMap).toHaveProperty("frame");
      expect(withMeta.shapeMap).toHaveProperty("shape2");
    });

    test("should regard the frame's bounds when it's selected with other shapes", () => {
      const shapeComposite = newShapeComposite({
        getStruct: getCommonStruct,
        shapes: [
          ...getShapes({ noExport: true }),
          createShape<RectangleShape>(getCommonStruct, "rectangle", {
            id: "outside",
            p: { x: 200, y: 0 },
            width: 10,
            height: 10,
            stroke: createStrokeStyle({ disabled: true }),
          }),
        ],
      });

      const { targetShapeComposite, range } = getExportParamsForSelectedShapes(shapeComposite, ["frame", "outside"]);
      expect(Object.keys(targetShapeComposite.shapeMap).sort()).toEqual(["outside", "shape1"]);
      expect(range).toEqual({ x: 0, y: 0, width: 210, height: 100 });
    });

    test("should exclude the frame group and its frames following parent-children rule, and use its bounds as the range", () => {
      const shapeComposite = newShapeComposite({
        getStruct: getCommonStruct,
        shapes: [
          createShape<FrameAlignGroupShape>(getCommonStruct, "frame_align_group", {
            id: "group",
            p: { x: 0, y: 0 },
            width: 100,
            height: 100,
            noExport: true,
            stroke: createStrokeStyle({ disabled: true }),
          }),
          ...getShapes().map((s) => (s.id === "frame" ? { ...s, parentId: "group" } : s)),
        ],
      });

      const { targetShapeComposite, range } = getExportParamsForSelectedShapes(shapeComposite, ["group"]);
      expect(Object.keys(targetShapeComposite.shapeMap)).toEqual(["shape1"]);
      expect(range).toEqual({ x: 0, y: 0, width: 100, height: 100 });
    });
  });
  test("should exclude noExport children of target parents", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "group", { id: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child1", parentId: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child2", parentId: "group", noExport: true }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedShapes(shapeComposite, ["group"]);
    expect(Object.keys(targetShapeComposite.shapeMap).sort()).toEqual(["child1", "group"]);

    const { targetShapeComposite: withMeta } = getExportParamsForSelectedShapes(shapeComposite, ["group"], true);
    expect(withMeta.shapeMap).toHaveProperty("child2");
  });

  test("should exclude group shapes losing all their children due to noExport", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "group", { id: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child1", parentId: "group", noExport: true }),
        createShape(getCommonStruct, "group", { id: "nested", parentId: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child2", parentId: "nested", noExport: true }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedShapes(shapeComposite, ["group"]);
    expect(targetShapeComposite.shapes).toHaveLength(0);

    const { targetShapeComposite: withMeta } = getExportParamsForSelectedShapes(shapeComposite, ["group"], true);
    expect(withMeta.shapes).toHaveLength(4);
  });

  test("should keep document order regardless of selection order", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "rectangle", { id: "a" }),
        createShape(getCommonStruct, "rectangle", { id: "b" }),
        createShape(getCommonStruct, "rectangle", { id: "c", noExport: true }),
      ],
    });

    const getRootIds = (ids: string[], withMeta = false) =>
      getExportParamsForSelectedShapes(shapeComposite, ids, withMeta).targetShapeComposite.mergedShapeTree.map(
        (t) => t.id,
      );
    expect(getRootIds(["b", "a"])).toEqual(["a", "b"]);
    expect(getRootIds(["b", "a", "c"])).toEqual(["a", "b"]);
    expect(getRootIds(["c", "b", "a"], true)).toEqual(["a", "b", "c"]);
  });

  test("should derive the range from noExport shapes when meta info is required", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "a",
          p: { x: 0, y: 0 },
          width: 10,
          height: 10,
          noExport: true,
          stroke: createStrokeStyle({ disabled: true }),
        }),
      ],
    });

    const { targetShapeComposite, range } = getExportParamsForSelectedShapes(shapeComposite, ["a"], true);
    expect(targetShapeComposite.shapeMap).toHaveProperty("a");
    expect(range).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });
});

describe("getExportParamsForSelectedRange", () => {
  test("should exclude shapes with noExport property", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "rectangle", { id: "shape1" }),
        createShape(getCommonStruct, "group", { id: "shape2", noExport: true }),
        createShape(getCommonStruct, "rectangle", { id: "shape3" }),
        createShape(getCommonStruct, "rectangle", { id: "shape4", parentId: "shape2" }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedRange(
      shapeComposite,
      shapeComposite.shapes.map((s) => s.id),
    );
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape1");
    expect(targetShapeComposite.shapeMap).not.toHaveProperty("shape2");
    expect(targetShapeComposite.shapeMap).toHaveProperty("shape3");
    expect(
      targetShapeComposite.shapeMap,
      "all children in no-export parents should be ignored regardless of their own property",
    ).not.toHaveProperty("shape4");

    // When withMeta is true, ignore noExport property.
    const { targetShapeComposite: targetShapeComposite2 } = getExportParamsForSelectedRange(
      shapeComposite,
      shapeComposite.shapes.map((s) => s.id),
      undefined,
      true,
    );
    expect(targetShapeComposite2.shapeMap).toHaveProperty("shape2");
    expect(targetShapeComposite2.shapeMap).toHaveProperty("shape4");
  });

  test("should not exclude shapes with noExport property for calculating the target area", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "shape1",
          p: { x: 0, y: 0 },
          width: 10,
          height: 10,
          stroke: createStrokeStyle({ disabled: true }),
        }),
        createShape<RectangleShape>(getCommonStruct, "rectangle", {
          id: "shape2",
          p: { x: 10, y: 10 },
          width: 10,
          height: 10,
          noExport: true,
          stroke: createStrokeStyle({ disabled: true }),
        }),
      ],
    });

    const { range } = getExportParamsForSelectedRange(
      shapeComposite,
      shapeComposite.shapes.map((s) => s.id),
    );
    expect(range).toEqualRect({ x: 0, y: 0, width: 20, height: 20 });
  });

  test("should exclude noExport children of target parents", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "group", { id: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child1", parentId: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child2", parentId: "group", noExport: true }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedRange(shapeComposite, ["group"]);
    expect(Object.keys(targetShapeComposite.shapeMap).sort()).toEqual(["child1", "group"]);
  });

  test("should exclude frame groups and noExport frames in them", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape<FrameAlignGroupShape>(getCommonStruct, "frame_align_group", {
          id: "group",
          p: { x: 0, y: 0 },
          width: 300,
          height: 300,
        }),
        createShape<RectangleShape>(getCommonStruct, "frame", {
          id: "frame",
          parentId: "group",
          p: { x: 0, y: 0 },
          width: 100,
          height: 100,
          noExport: true,
        }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedRange(shapeComposite, ["frame"]);
    expect(targetShapeComposite.shapes).toHaveLength(0);

    const { targetShapeComposite: withMeta } = getExportParamsForSelectedRange(
      shapeComposite,
      ["frame"],
      undefined,
      true,
    );
    expect(Object.keys(withMeta.shapeMap)).toEqual(["frame"]);
  });

  test("should exclude group shapes losing all their children due to noExport", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape(getCommonStruct, "group", { id: "group" }),
        createShape(getCommonStruct, "rectangle", { id: "child1", parentId: "group", noExport: true }),
        createShape(getCommonStruct, "rectangle", { id: "child2", parentId: "group", noExport: true }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedRange(shapeComposite, ["group"]);
    expect(targetShapeComposite.shapes).toHaveLength(0);
  });

  test("should include frames in frame groups unless they have noExport property", () => {
    const shapeComposite = newShapeComposite({
      getStruct: getCommonStruct,
      shapes: [
        createShape<FrameAlignGroupShape>(getCommonStruct, "frame_align_group", {
          id: "group",
          p: { x: -10, y: -10 },
          width: 330,
          height: 120,
        }),
        createShape<RectangleShape>(getCommonStruct, "frame", {
          id: "frameA",
          parentId: "group",
          p: { x: 0, y: 0 },
          width: 100,
          height: 100,
          stroke: createStrokeStyle({ disabled: true }),
        }),
        createShape<RectangleShape>(getCommonStruct, "frame", {
          id: "frameB",
          parentId: "group",
          p: { x: 110, y: 0 },
          width: 100,
          height: 100,
          stroke: createStrokeStyle({ disabled: true }),
        }),
      ],
    });

    const { targetShapeComposite } = getExportParamsForSelectedRange(shapeComposite, ["frameA"]);
    expect(Object.keys(targetShapeComposite.shapeMap)).toEqual(["frameA"]);
  });
});
