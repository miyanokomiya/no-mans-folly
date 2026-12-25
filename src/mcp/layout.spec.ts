import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Size } from "../models";
import type { DocOutput } from "../models/document";
import { newShapeStore } from "../stores/shapes";
import type { LineShape } from "../shapes/line";
import { addShapesToSheet, deleteShapesFromSheet, summarizeSheet, updateShapesInSheet } from "./sheetContent";

const box = { type: "rectangle", width: 100, height: 50 } as const;

async function measureText(doc: DocOutput): Promise<Size> {
  return { width: (doc.map((d) => d.insert).join("").length - 1) * 10, height: 10 };
}

type AddInput = Parameters<typeof addShapesToSheet>[2];
type UpdateInput = Parameters<typeof updateShapesInSheet>[2];

function setup() {
  const doc = new Y.Doc();
  return {
    doc,
    add: (input: AddInput) => addShapesToSheet(doc, measureText, input),
    update: (input: UpdateInput) => updateShapesInSheet(doc, measureText, input),
    getSummary: (id: string) => summarizeSheet(doc, 0, 100).shapes.find((s) => s.id === id)!,
    getIds: (parentId?: string) =>
      summarizeSheet(doc, 0, 100)
        .shapes.filter((s) => s.parentId === parentId)
        .map((s) => s.id),
  };
}

const boxes = ["a", "b", "c"].map((ref) => ({ ...box, ref }));

describe("layouts", () => {
  test("should place members in order and return their bounds", async () => {
    const { add, getSummary, getIds } = setup();
    const res = await add({
      shapes: boxes,
      layouts: [{ ref: "row", direction: "row", x: 10, y: 20, members: ["c", "a", "b"] }],
    });
    expect(res.layoutBounds).toEqual({
      c: { x: 10, y: 20, width: 100, height: 50 },
      a: { x: 130, y: 20, width: 100, height: 50 },
      b: { x: 250, y: 20, width: 100, height: 50 },
      row: { x: 10, y: 20, width: 340, height: 50 },
    });
    expect(getSummary(res.shapeIds.row).layout).toEqual({
      direction: "row",
      gap: 20,
      lineGap: 20,
      padding: 0,
      align: "start",
      justify: "start",
      width: "fit",
      height: "fit",
    });
    expect(getSummary(res.shapeIds.row).stroke).toBe(undefined);
    expect(getIds(res.shapeIds.row)).toEqual(["c", "a", "b"].map((ref) => res.shapeIds[ref]));
  });

  test("should place nested layouts, texts, tables, groups and trees", async () => {
    const { add, doc } = setup();
    const res = await add({
      shapes: [...boxes, { ...box, ref: "g0", x: 1000, y: 1000 }, { ...box, ref: "g1", x: 1010, y: 1060 }],
      texts: [{ ref: "title", text: "title" }],
      tables: [{ ref: "table", rows: [["v"]] }],
      treeNodes: [
        { ref: "root", text: "r" },
        { ref: "node", parent: "root", text: "n" },
      ],
      groups: [{ ref: "group", members: ["g0", "g1"] }],
      layouts: [
        { ref: "row", direction: "row", members: ["a", "b", "c"], gap: 10 },
        {
          ref: "all",
          direction: "column",
          x: 0,
          y: 0,
          members: ["title", "row", "group", "table", "root"],
          stroke: "#000000",
        },
      ],
    });
    const bounds = res.layoutBounds!;
    expect(bounds.title).toMatchObject({ x: 20, y: 20 });
    expect(bounds.row).toEqual({ x: 20, y: 50, width: 320, height: 50 });
    expect(bounds.c).toEqual({ x: 240, y: 50, width: 100, height: 50 });
    expect(bounds.group).toEqual({ x: 20, y: 120, width: 110, height: 110 });
    expect(bounds.table).toMatchObject({ x: 20, y: 250 });
    expect(bounds.root.y).toBeCloseTo(bounds.table.y + bounds.table.height + 20);
    expect(bounds.node.x).toBe(bounds.root.x + bounds.root.width + 50);
    expect(bounds.all.height).toBeCloseTo(bounds.root.y + bounds.root.height + 20);
    const shapeMap = newShapeStore({ ydoc: doc }).shapeComposite.shapeMap;
    expect(shapeMap[res.shapeIds.g1].p).toEqualPoint({ x: 30, y: 180 });
  });

  test("should choose sides of connectors after placing shapes", async () => {
    const { add } = setup();
    const res = await add({
      shapes: boxes,
      connectors: [
        { from: "a", to: "b", route: "elbow", labels: [{ text: "x" }] },
        { from: "b", to: "c", route: "elbow" },
      ],
      layouts: [{ ref: "l", direction: "column", x: 0, y: 0, gap: 50, members: ["a", "b", "c"] }],
    });
    expect(res.connectors[0].path).toEqual([
      { x: 50, y: 50 },
      { x: 50, y: 100 },
    ]);
    expect(res.connectors[0].labels![0].bounds).toMatchObject({ x: 45, y: 70 });
    expect(res.connectors[1].path).toEqual([
      { x: 50, y: 150 },
      { x: 50, y: 200 },
    ]);
  });

  test("should wrap members and distribute them", async () => {
    const { add } = setup();
    const { layoutBounds } = await add({
      shapes: boxes,
      layouts: [
        { ref: "l", direction: "row", x: 0, y: 0, members: ["a", "b", "c"], width: 260, lineGap: 5, justify: "center" },
      ],
    });
    expect(layoutBounds!.a).toMatchObject({ x: 20, y: 0 });
    expect(layoutBounds!.b).toMatchObject({ x: 140, y: 0 });
    expect(layoutBounds!.c).toMatchObject({ x: 80, y: 55 });
    expect(layoutBounds!.l).toMatchObject({ width: 260, height: 105 });
  });

  test("should add members to existing layouts", async () => {
    const { add, getIds } = setup();
    const { shapeIds } = await add({
      shapes: [boxes[0], boxes[1], { ...boxes[2], x: 0, y: 500 }],
      layouts: [{ ref: "l", direction: "row", x: 0, y: 0, members: ["a", "b"] }],
    });
    const res = await add({
      shapes: [{ ...box, ref: "d" }],
      addToLayouts: [{ id: shapeIds.l, members: ["d", shapeIds.c], before: shapeIds.b }],
    });
    expect(getIds(shapeIds.l)).toEqual([shapeIds.a, res.shapeIds.d, shapeIds.c, shapeIds.b]);
    expect(res.movedBounds).toEqual({
      [shapeIds.l]: { x: 0, y: 0, width: 460, height: 50 },
      [shapeIds.c]: { x: 240, y: 0, width: 100, height: 50 },
      [shapeIds.b]: { x: 360, y: 0, width: 100, height: 50 },
    });
    expect(res.layoutBounds).toEqual({ d: { x: 120, y: 0, width: 100, height: 50 } });
  });

  test("should update layouts and their members, and keep unspecified options", async () => {
    const { add, update, getSummary, getIds } = setup();
    const { shapeIds, connectors } = await add({
      shapes: boxes,
      connectors: [{ from: "a", to: "b" }],
      layouts: [{ ref: "l", direction: "row", x: 0, y: 0, gap: 30, lineGap: 10, members: ["a", "b", "c"] }],
    });
    const { a, b, c, l } = shapeIds;
    const res0 = await update({ shapes: [{ id: a, width: 200 }] });
    expect(res0.movedBounds?.[b]).toEqual({ x: 230, y: 0, width: 100, height: 50 });

    const res1 = await update({ layouts: [{ id: l, direction: "column", members: [b, a] }] });
    expect(getSummary(l).layout).toMatchObject({ direction: "column", gap: 30, lineGap: 10 });
    expect(getSummary(l).bounds).toEqual({ x: 0, y: 0, width: 200, height: 130 });
    expect(getIds(l)).toEqual([b, a]);
    expect(getSummary(c).parentId).toBe(undefined);
    expect(res1.movedBounds?.[a]).toEqual({ x: 0, y: 80, width: 200, height: 50 });
    expect(res1.connectors.map((v) => v.id)).toEqual([connectors[0].id]);

    await update({ shapes: [{ id: l, x: 100, y: 100 }] });
    expect(getSummary(b).bounds).toMatchObject({ x: 100, y: 100 });

    await update({ layouts: [{ id: l, members: [] }] });
    expect(getIds(l)).toEqual([]);
    expect(getSummary(a).bounds).toEqual({ x: 100, y: 180, width: 200, height: 50 });
  });

  test("should route connectors properly when they are updated along with their shapes", async () => {
    const { add, update } = setup();
    const { shapeIds } = await add({
      shapes: [
        { ...box, ref: "a", x: 0, y: 0 },
        { ...box, ref: "b", x: 300, y: 300 },
      ],
      connectors: [{ ref: "k", from: "a", to: "b", route: "elbow", fromSide: "right", toSide: "left" }],
      layouts: [{ ref: "l", direction: "row", x: 300, y: 300, members: ["b"] }],
    });
    const { l, k } = shapeIds;
    const path = [
      { x: 100, y: 25 },
      { x: 420, y: 25 },
      { x: 420, y: 320 },
    ];
    const connectors = [{ id: k, toSide: "top", toPosition: 0 } as const];
    const res = await update({ shapes: [{ id: l, x: 420, y: 320 }], connectors });
    expect(res.connectors[0].path).toEqual(path);
    const res1 = await update({ layouts: [{ id: l, padding: 10 }], connectors });
    expect(res1.connectors[0].path).toEqual([path[0], { x: 430, y: 25 }, { x: 430, y: 330 }]);
  });

  test("should throw and leave the doc as it is when the input is invalid", async () => {
    const { add, update, doc } = setup();
    const { shapeIds, connectors } = await add({
      shapes: [...boxes, { ...box, ref: "d", x: 0, y: 300 }, { ...box, ref: "e", x: 300, y: 300 }],
      connectors: [{ from: "a", to: "d" }],
      groups: [{ ref: "g", members: ["d", "e"] }],
      layouts: [
        { ref: "l0", direction: "row", members: ["a", "b"] },
        { ref: "l", direction: "row", x: 0, y: 0, members: ["l0", "c"] },
      ],
    });
    const before = Y.encodeStateAsUpdate(doc);
    const { l, l0, a, d } = shapeIds;
    const layout = { ref: "n", direction: "row", x: 0, y: 0 } as const;
    await expect(add({ shapes: [{ ...box, ref: "n" }] })).rejects.toThrow("x and y are required");
    await expect(add({ layouts: [{ ref: "n", direction: "row", members: [a] }] })).rejects.toThrow("x and y");
    await expect(add({ layouts: [{ ...layout, members: ["x"] }] })).rejects.toThrow("member not found");
    await expect(add({ layouts: [{ ...layout, members: [a, a] }] })).rejects.toThrow("only once");
    await expect(add({ layouts: [{ ...layout, members: [d] }] })).rejects.toThrow("can't be a member");
    await expect(add({ layouts: [{ ...layout, members: [connectors[0].id] }] })).rejects.toThrow("can't be a member");
    await expect(add({ addToLayouts: [{ id: a, members: [l] }] })).rejects.toThrow("isn't a layout");
    await expect(add({ addToLayouts: [{ id: l0, members: [l] }] })).rejects.toThrow("can't contain themselves");
    await expect(add({ addToLayouts: [{ id: l0, members: [a], before: d }] })).rejects.toThrow("before");
    await expect(update({ layouts: [{ id: l0, members: [l0] }] })).rejects.toThrow("can't contain themselves");
    await expect(update({ layouts: [{ id: l0, members: ["x"] }] })).rejects.toThrow("Shape not found");
    await expect(
      update({
        layouts: [
          { id: l0, members: [a] },
          { id: l, members: [a] },
        ],
      }),
    ).rejects.toThrow("only one layout");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });
});

describe("layouts with existing shapes", () => {
  test("should refuse to rearrange layouts having locked shapes", async () => {
    const { add, update, doc } = setup();
    const { shapeIds } = await add({
      shapes: boxes,
      layouts: [{ ref: "l", direction: "row", x: 0, y: 0, members: ["a", "b", "c"] }],
    });
    const store = newShapeStore({ ydoc: doc });
    store.patchEntity(shapeIds.b, { locked: true });
    await expect(update({ layouts: [{ id: shapeIds.l, gap: 50 }] })).rejects.toThrow("locked");
    await expect(update({ layouts: [{ id: shapeIds.l, members: [shapeIds.a] }] })).rejects.toThrow("locked");
  });

  test("should refuse groups whose bounds are unstable", async () => {
    const { add } = setup();
    const shapes = boxes.map((b, i) => ({ ...b, x: i * 200, y: 0 }));
    const layouts: AddInput["layouts"] = [{ ref: "l", direction: "row", x: 0, y: 0, members: ["g"] }];
    await expect(
      add({
        shapes,
        layouts,
        connectors: [{ ref: "k", from: "b", to: "c" }],
        groups: [{ ref: "g", members: ["a", "b", "k"] }],
      }),
    ).rejects.toThrow("outside the group");
    await expect(
      add({
        shapes,
        layouts,
        treeNodes: [{ ref: "r", x: 0, y: 300 }],
        groups: [{ ref: "g", members: ["a", "r"] }],
      }),
    ).rejects.toThrow("containing trees");
    const { layoutBounds } = await add({
      shapes,
      layouts,
      connectors: [{ ref: "k", from: "a", to: "b" }],
      groups: [{ ref: "g", members: ["a", "b", "k"] }],
    });
    expect(layoutBounds!.g).toEqual({ x: 0, y: 0, width: 300, height: 50 });
  });

  test("should place new layouts behind connectors when members come from other layouts", async () => {
    const { add, getIds } = setup();
    const { shapeIds, connectors } = await add({
      shapes: boxes,
      connectors: [{ from: "a", to: "b" }],
      layouts: [{ ref: "l", direction: "row", x: 0, y: 0, members: ["a", "b", "c"] }],
    });
    const { a, b, l } = shapeIds;
    const res = await add({
      layouts: [{ ref: "n", direction: "row", x: 0, y: 300, members: [a, b], fill: "#ffffff" }],
    });
    expect(getIds()).toEqual([l, res.shapeIds.n, connectors[0].id]);
  });

  test("should return bounds of members moved by deletion", async () => {
    const { add, doc } = setup();
    const { shapeIds } = await add({
      shapes: boxes,
      layouts: [{ ref: "l", direction: "row", x: 0, y: 0, members: ["a", "b", "c"] }],
    });
    const { movedBounds } = deleteShapesFromSheet(doc, [shapeIds.b]);
    expect(movedBounds?.[shapeIds.c]).toMatchObject({ x: 120 });
  });
});

describe("trees", () => {
  const nodes = [
    { ref: "root", x: 0, y: 0, text: "root" },
    { ref: "a", parent: "root", text: "a" },
    { ref: "b", parent: "root", text: "b" },
    { ref: "aa", parent: "a", text: "aa" },
  ];

  test("should place nodes in the direction of the root", async () => {
    const { add, getSummary } = setup();
    const { shapeIds, layoutBounds } = await add({
      treeNodes: [{ ...nodes[0], direction: "down" }, ...nodes.slice(1)],
    });
    expect(layoutBounds).toEqual({
      root: { x: 0, y: 0, width: 120, height: 50 },
      a: { x: -75, y: 100, width: 120, height: 50 },
      b: { x: 75, y: 100, width: 120, height: 50 },
      aa: { x: -75, y: 200, width: 120, height: 50 },
    });
    expect(getSummary(shapeIds.aa)).toMatchObject({
      type: "tree_node",
      parentId: shapeIds.root,
      treeParentId: shapeIds.a,
      treeDirection: "down",
    });
  });

  test("should add nodes to existing trees, and follow their direction", async () => {
    const { add, getSummary } = setup();
    const { shapeIds } = await add({ treeNodes: [{ ...nodes[0], direction: "indented" }, ...nodes.slice(1)] });
    const res = await add({
      treeNodes: [
        { ref: "c", parent: shapeIds.root },
        { ref: "ab", parent: shapeIds.a },
        { ref: "aba", parent: "ab" },
      ],
    });
    ["c", "ab", "aba"].forEach((ref) => expect(getSummary(res.shapeIds[ref]).treeDirection).toBe("indented"));
    expect(res.movedBounds).toHaveProperty(shapeIds.b);
    expect(res.layoutBounds!.c.y).toBeGreaterThan(res.movedBounds![shapeIds.b].y);
  });

  test("should place children on the right by default even when others are on the left", async () => {
    const { add } = setup();
    const { shapeIds, layoutBounds } = await add({
      treeNodes: [nodes[0], { ...nodes[1], direction: "left" }, nodes[2]],
    });
    expect(layoutBounds!.a.x).toBe(-170);
    expect(layoutBounds!.b.x).toBe(170);
    const res = await add({ treeNodes: [{ ref: "c", parent: shapeIds.root }] });
    expect(res.layoutBounds!.c.x).toBe(170);
  });

  test("should let children of the root go to both sides", async () => {
    const { add } = setup();
    const { layoutBounds, connectors } = await add({
      treeNodes: [nodes[0], nodes[1], { ...nodes[2], direction: "left" }, { ref: "bb", parent: "b" }],
      shapes: [{ ...box, ref: "s", x: 170, y: 300 }],
      connectors: [{ from: "a", to: "s", route: "elbow" }],
    });
    expect(layoutBounds!.a.x).toBe(170);
    expect(layoutBounds!.b.x).toBe(-170);
    expect(layoutBounds!.bb.x).toBe(-340);
    expect(connectors[0].path[0]).toEqual({ x: 230, y: 50 });
  });

  test("should delete descendants along with the node", async () => {
    const { doc, add, getIds } = setup();
    const { shapeIds } = await add({ treeNodes: nodes });
    const { deletedIds } = deleteShapesFromSheet(doc, [shapeIds.a]);
    expect(deletedIds.sort()).toEqual([shapeIds.a, shapeIds.aa].sort());
    expect(getIds(shapeIds.root)).toEqual([shapeIds.b]);
  });

  test("should throw when the input is invalid", async () => {
    const { add } = setup();
    const { shapeIds } = await add({ treeNodes: nodes, shapes: [{ ...box, ref: "s", x: 0, y: 900 }] });
    const { root, a, s } = shapeIds;
    await expect(add({ treeNodes: [{ ref: "n" }] })).rejects.toThrow("x and y are required");
    await expect(add({ treeNodes: [{ ref: "n", parent: "x" }] })).rejects.toThrow("not found");
    await expect(add({ treeNodes: [{ ref: "n", parent: s }] })).rejects.toThrow("isn't a tree node");
    await expect(add({ treeNodes: [{ ref: "n", parent: a, direction: "up" }] })).rejects.toThrow("their own direction");
    await expect(add({ treeNodes: [{ ref: "n", parent: a, childGap: 1 }] })).rejects.toThrow("siblingGap");
    await expect(add({ treeNodes: [{ ref: "n", parent: root, direction: "indented" }] })).rejects.toThrow("mixed");
  });
});

test("should connect a line to the root of a tree and a point", async () => {
  const { doc, add } = setup();
  const res = await add({
    treeNodes: [{ ref: "root", x: 0, y: 0 }],
    connectors: [{ from: "root", to: { x: 300, y: 25 } }],
  });
  const line = newShapeStore({ ydoc: doc }).getEntity(res.connectors[0].id) as LineShape;
  expect(line.pConnection?.id).toBe(res.shapeIds.root);
});
