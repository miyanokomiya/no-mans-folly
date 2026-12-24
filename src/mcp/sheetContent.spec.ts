import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  ADDABLE_SHAPE_TYPES,
  type ConnectorUpdateInput,
  type NewConnectorInput,
  type NewShapeInput,
  type NewTextInput,
  type ShapeUpdateInput,
  addShapesToSheet,
  deleteShapesFromSheet,
  hasAnyShape,
  hasChangesOf,
  summarizeSheet,
  updateShapesInSheet,
} from "./sheetContent";
import { newShapeStore } from "../stores/shapes";
import { newDocumentStore } from "../stores/documents";
import type { Size } from "../models";
import type { DocOutput } from "../models/document";
import { LineShape } from "../shapes/line";
import type { TextShape } from "../shapes/text";
import type { TreeNodeShape } from "../shapes/tree/treeNode";
import type { TreeRootShape } from "../shapes/tree/treeRoot";
import { createShape, getCommonStruct } from "../shapes";

const box = { type: "rectangle", width: 100, height: 50 } as const;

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

function add(doc: Y.Doc, shapes: NewShapeInput[], connectors: NewConnectorInput[], texts?: NewTextInput[]) {
  return addShapesToSheet(doc, measureText, { shapes, texts, connectors });
}

function update(doc: Y.Doc, shapes: ShapeUpdateInput[], connectors: ConnectorUpdateInput[] = []) {
  return updateShapesInSheet(doc, measureText, { shapes, connectors });
}

function getLine(ydoc: Y.Doc, id: string): LineShape {
  return newShapeStore({ ydoc }).getEntity(id) as LineShape;
}

describe("addShapesToSheet", () => {
  test("should add shapes with the specified bounds regardless of their types", async () => {
    const doc = new Y.Doc();
    const inputs = ADDABLE_SHAPE_TYPES.map((type, i) => ({
      ref: type,
      type,
      x: i * 200,
      y: 10,
      width: 120,
      height: 60,
      text: type,
    }));
    const res = await add(doc, inputs, []);
    const summary = summarizeSheet(doc, 0, 100);
    expect(summary.total).toBe(inputs.length);
    summary.shapes.forEach((s, i) => {
      expect(s.id).toBe(res.shapeIds[inputs[i].ref]);
      expect(s.type).toBe(inputs[i].type);
      expect(s.text, s.type).toBe(inputs[i].type);
      expect(s.bounds, s.type).toEqual({ x: i * 200, y: 10, width: 120, height: 60 });
    });
  });

  test("should attach connectors to the outlines of new shapes and existing ones", async () => {
    const doc = new Y.Doc();
    const res0 = await add(doc, [{ ...box, ref: "a", x: 0, y: 0 }], []);
    const a = res0.shapeIds.a;
    const res1 = await add(
      doc,
      [{ ...box, ref: "b", x: 300, y: 0 }],
      [
        { from: a, to: "b" },
        { from: "b", to: a, route: "elbow", startHead: "dot", endHead: "none" },
      ],
    );
    const line = getLine(doc, res1.connectorIds[0]);
    expect(line.p).toEqualPoint({ x: 100, y: 25 });
    expect(line.q).toEqualPoint({ x: 300, y: 25 });
    expect(line.pConnection?.id).toBe(a);
    expect(line.qConnection?.id).toBe(res1.shapeIds.b);
    expect(line.qHead?.type).toBe("closed_filled");

    const elbow = getLine(doc, res1.connectorIds[1]);
    expect(elbow.lineType).toBe("elbow");
    expect(elbow.p).toEqualPoint({ x: 300, y: 25 });
    expect(elbow.pHead?.type).toBe("dot_filled");
    expect(elbow.qHead).toBe(undefined);
  });

  test("should return the update that applies to the original doc and place new shapes in front", async () => {
    const doc = new Y.Doc();
    const original = await add(doc, [{ ...box, ref: "a", x: 0, y: 0 }], []);
    const appDoc = new Y.Doc();
    Y.applyUpdate(appDoc, Y.encodeStateAsUpdate(doc));

    const res = await add(doc, [{ ...box, ref: "b", x: 300, y: 0, text: "line1\n\nline3" }], []);
    expect(hasChangesOf(appDoc, doc)).toBe(false);
    Y.applyUpdate(appDoc, res.update);
    expect(hasChangesOf(appDoc, doc)).toBe(true);
    expect(summarizeSheet(appDoc, 0, 10).shapes.map((s) => s.id)).toEqual([original.shapeIds.a, res.shapeIds.b]);

    const doc1 = newDocumentStore({ ydoc: appDoc }).getDocMap()[res.shapeIds.b];
    expect(doc1.map((d) => d.insert).join("")).toBe("line1\n\nline3\n");
    expect(doc1.at(-1)?.attributes).toEqual({ direction: "middle", align: "center" });
  });

  test("should apply colors", async () => {
    const doc = new Y.Doc();
    await add(doc, [{ ...box, ref: "a", x: 0, y: 0, fill: "#ff0010", stroke: "none" }], []);
    const [a] = summarizeSheet(doc, 0, 10).shapes;
    expect(a.fill).toBe("#ff0010");
    expect(a.stroke).toBe(undefined);
  });

  test("should throw and leave the doc as it is when the input is invalid", async () => {
    const doc = new Y.Doc();
    const a = { ...box, ref: "a", x: 0, y: 0 };
    const b = { ...box, ref: "b", x: 300, y: 0 };
    await expect(add(doc, [a], [{ from: "a", to: "x" }])).rejects.toThrow("not found: x");
    await expect(add(doc, [a, a], [])).rejects.toThrow("unique");
    await expect(add(doc, [a], [{ from: "a", to: "a" }])).rejects.toThrow("two different shapes");
    expect(summarizeSheet(doc, 0, 10).total).toBe(0);

    const { connectorIds } = await add(doc, [a, b], [{ from: "a", to: "b" }]);
    await expect(add(doc, [{ ...a, ref: "c" }], [{ from: "c", to: connectorIds[0] }])).rejects.toThrow("lines");
  });
});

describe("standalone texts", () => {
  test("should add texts fitting their content, and connect them", async () => {
    const doc = new Y.Doc();
    const res = await add(
      doc,
      [{ ...box, ref: "a", x: 0, y: 200 }],
      [{ from: "t1", to: "a" }],
      [
        { ref: "t1", x: 10, y: 20, text: "Title", fontSize: 20, bold: true, textColor: "#ff0000", textAlign: "center" },
        { ref: "t2", x: 10, y: 60, text: "0123456789", maxWidth: 40 },
      ],
    );
    expect(res.textBounds).toEqual({
      t1: { x: 10, y: 20, width: 100, height: 20 },
      t2: { x: 10, y: 60, width: 40, height: 30 },
    });
    const { shapes } = summarizeSheet(doc, 0, 10);
    expect(shapes.map((s) => s.type)).toEqual(["rectangle", "text", "text", "line"]);
    expect(shapes[1]).toMatchObject({ id: res.shapeIds.t1, text: "Title", fontSize: 20, maxWidth: 600 });
    expect(shapes[2]).toMatchObject({ text: "0123456789", maxWidth: 40, bounds: res.textBounds.t2 });
    expect(shapes[3]).toMatchObject({ from: res.shapeIds.t1, to: res.shapeIds.a });

    const docMap = newDocumentStore({ ydoc: doc }).getDocMap();
    const inline = { size: 20, bold: true, color: "rgba(255,0,0,1)" };
    expect(docMap[res.shapeIds.t1]).toEqual([
      { insert: "Title", attributes: inline },
      { insert: "\n", attributes: { ...inline, align: "center", direction: "middle" } },
    ]);
    expect(docMap[res.shapeIds.t2].at(-1)?.attributes?.align).toBe("left");
  });

  test("should fit texts to their content whenever it's updated", async () => {
    const doc = new Y.Doc();
    const { t } = (await add(doc, [], [], [{ ref: "t", x: 0, y: 0, text: "Title" }])).shapeIds;
    const getBounds = async (input: Omit<ShapeUpdateInput, "id">) =>
      (await update(doc, [{ id: t, ...input }])).shapes[0].bounds;

    expect(await getBounds({ text: "Long title" })).toEqual({ x: 0, y: 0, width: 100, height: 10 });
    expect(await getBounds({ fontSize: 20, bold: true })).toEqual({ x: 0, y: 0, width: 200, height: 20 });
    expect(await getBounds({ maxWidth: 100, x: 0.1, y: 7.7 })).toEqual({ x: 0.1, y: 7.7, width: 100, height: 40 });
    expect(await getBounds({ textAlign: "right" })).toEqual({ x: 0.1, y: 7.7, width: 100, height: 40 });
    expect(newDocumentStore({ ydoc: doc }).getDocMap()[t]).toEqual([
      { insert: "Long title", attributes: { size: 20, bold: true } },
      { insert: "\n", attributes: { size: 20, bold: true, align: "right", direction: "middle" } },
    ]);
    await update(doc, [{ id: t, bold: false }]);
    expect(newDocumentStore({ ydoc: doc }).getDocMap()[t][0].attributes).toEqual({ size: 20 });

    // Moving doesn't affect the size.
    expect(await getBounds({ x: 50 })).toEqual({ x: 50, y: 7.7, width: 100, height: 40 });
    expect((newShapeStore({ ydoc: doc }).getEntity(t) as TextShape).maxWidth).toBe(100);
  });

  test("should place the text at the specified position regardless of its alignment to the anchor", async () => {
    const doc = new Y.Doc();
    const { t } = (await add(doc, [], [], [{ ref: "t", x: 0, y: 0, text: "Title" }])).shapeIds;
    newShapeStore({ ydoc: doc }).patchEntity(t, { hAlign: "right" } as Partial<TextShape>);
    const res0 = await update(doc, [{ id: t, text: "0123456789" }]);
    expect(res0.shapes[0].bounds).toEqual({ x: -50, y: 0, width: 100, height: 10 });
    const res1 = await update(doc, [{ id: t, text: "Title", x: 5 }]);
    expect(res1.shapes[0].bounds).toEqual({ x: 5, y: 0, width: 50, height: 10 });
  });

  test("should throw and leave the doc as it is when the input is invalid", async () => {
    const doc = new Y.Doc();
    const text = { ref: "t", x: 0, y: 0, text: "Title" };
    await expect(add(doc, [], [], [{ ...text, text: " \n" }])).rejects.toThrow("empty");
    await expect(add(doc, [], [], [text, text])).rejects.toThrow("unique");
    const { t, a } = (await add(doc, [{ ...box, ref: "a", x: 0, y: 0 }], [], [text])).shapeIds;

    const before = Y.encodeStateAsUpdate(doc);
    await expect(update(doc, [{ id: t, text: "" }])).rejects.toThrow("empty");
    await expect(update(doc, [{ id: t, width: 10 }])).rejects.toThrow("maxWidth");
    await expect(update(doc, [{ id: a, maxWidth: 10 }])).rejects.toThrow("Only text shapes");
    const failed = updateShapesInSheet(doc, () => Promise.reject(new Error("failed")), {
      shapes: [
        { id: a, x: 1 },
        { id: t, text: "a" },
      ],
    });
    await expect(failed).rejects.toThrow("failed");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });
});

describe("updateShapesInSheet", () => {
  async function setup() {
    const doc = new Y.Doc();
    const { shapeIds, connectorIds } = await add(
      doc,
      [
        { ...box, ref: "a", x: 0, y: 0, text: "A" },
        { ...box, ref: "b", x: 300, y: 0, stroke: "#112233" },
        { ...box, ref: "c", x: 300, y: 300 },
      ],
      [{ from: "a", to: "b" }],
    );
    return { doc, ...shapeIds, line: connectorIds[0] } as { doc: Y.Doc; a: string; b: string; c: string; line: string };
  }

  test("should move and resize shapes along with connected lines", async () => {
    const { doc, a, b, line } = await setup();
    const res = await update(
      doc,
      [
        { id: b, x: 400, y: 100, width: 200 },
        { id: a, y: 100 },
      ],
      [],
    );
    expect(res.shapes).toEqual([
      { id: b, bounds: { x: 400, y: 100, width: 200, height: 50 } },
      { id: a, bounds: { x: 0, y: 100, width: 100, height: 50 } },
    ]);
    expect(getLine(doc, line).p).toEqualPoint({ x: 100, y: 125 });
    expect(getLine(doc, line).q).toEqualPoint({ x: 400, y: 125 });
  });

  test("should move children along with their group", async () => {
    const { doc, a, c } = await setup();
    const store = newShapeStore({ ydoc: doc });
    store.addEntity(createShape(getCommonStruct, "group", { id: "g", findex: store.createLastIndex() }));
    store.patchEntities({ [a]: { parentId: "g" }, [c]: { parentId: "g" } });
    const res = await update(
      doc,
      [
        { id: "g", x: 10 },
        { id: c, y: 400 },
      ],
      [],
    );
    expect(res.shapes[0].bounds).toEqual({ x: 10, y: 0, width: 400, height: 450 });
    expect(res.shapes[1].bounds).toEqual({ x: 310, y: 400, width: 100, height: 50 });
    expect(newShapeStore({ ydoc: doc }).getEntity(a)?.p).toEqualPoint({ x: 10, y: 0 });
  });

  test("should update styles and keep unspecified ones", async () => {
    const { doc, b } = await setup();
    await update(doc, [{ id: b, fill: "#445566" }], []);
    const get = () => summarizeSheet(doc, 0, 10).shapes.find((s) => s.id === b)!;
    expect([get().fill, get().stroke]).toEqual(["#445566", "#112233"]);
    await update(doc, [{ id: b, fill: "none" }], []);
    expect(get().fill).toBe(undefined);
    await update(doc, [{ id: b, fill: "#000000" }], []);
    expect(get().fill).toBe("#000000");
  });

  test("should replace text and inherit its style", async () => {
    const { doc, a } = await setup();
    const store = newDocumentStore({ ydoc: doc });
    store.patchDoc(a, [
      { retain: 1, attributes: { bold: true } },
      { retain: 1, attributes: { align: "left" } },
    ]);
    await update(doc, [{ id: a, text: "B\nC" }], []);
    const block = { align: "left", direction: "middle" };
    expect(store.getDocMap()[a]).toEqual([
      { insert: "B", attributes: { bold: true } },
      { insert: "\n", attributes: block },
      { insert: "C", attributes: { bold: true } },
      { insert: "\n", attributes: block },
    ]);
    await update(doc, [{ id: a, text: "" }], []);
    expect(store.getDocMap()[a]).toEqual([{ insert: "\n", attributes: block }]);
  });

  test("should resize other shapes that fit their text", async () => {
    const doc = new Y.Doc();
    const store = newShapeStore({ ydoc: doc });
    store.addEntity(createShape<TreeRootShape>(getCommonStruct, "tree_root", { id: "root", findex: "a", width: 100 }));
    store.addEntity(
      createShape<TreeNodeShape>(getCommonStruct, "tree_node", {
        id: "node",
        findex: "b",
        parentId: "root",
        treeParentId: "root",
      }),
    );
    const x = store.shapeComposite.getWrapperRect(store.getEntity("node")!).x;
    const res = await update(doc, [{ id: "root", text: "0123456789012345678901234567890123456789" }]);
    expect(res.shapes[0].bounds.width).toBeGreaterThan(100);
    expect(newDocumentStore({ ydoc: doc }).getDocMap().root[0].insert).toHaveLength(40);
    expect(store.shapeComposite.getWrapperRect(store.getEntity("node")!).x).toBeGreaterThan(x);
  });

  test("should style text of shapes and keep its content", async () => {
    const { doc, a, b } = await setup();
    await update(doc, [{ id: a, text: "A\nB" }]);
    await update(doc, [
      { id: a, fontSize: 20, textAlign: "left" },
      { id: b, bold: true },
    ]);
    const { shapes } = summarizeSheet(doc, 0, 10);
    expect(shapes[0]).toMatchObject({ text: "A\nB", fontSize: 20, bounds: { width: 100, height: 50 } });
    const docMap = newDocumentStore({ ydoc: doc }).getDocMap();
    expect(docMap[a].filter((d) => d.insert === "\n").map((d) => d.attributes?.align)).toEqual(["left", "left"]);
    expect(docMap[b]).toEqual([{ insert: "\n", attributes: { bold: true, align: "center", direction: "middle" } }]);
  });

  test("should update connectors", async () => {
    const { doc, a, c, line } = await setup();
    await update(doc, [], [{ id: line, to: c, route: "elbow", startHead: "dot", endHead: "none", stroke: "#ff0000" }]);
    const updated = getLine(doc, line);
    expect(updated.pConnection?.id).toBe(a);
    expect(updated.qConnection?.id).toBe(c);
    expect(updated.lineType).toBe("elbow");
    expect(updated.body?.length).toBeGreaterThan(0);
    expect(updated.pHead?.type).toBe("dot_filled");
    expect(updated.qHead).toBe(undefined);
    expect(updated.stroke).toMatchObject({ color: { r: 255, g: 0, b: 0 }, width: 2 });

    await update(doc, [], [{ id: line, route: "straight" }]);
    expect(getLine(doc, line).lineType).toBe(undefined);
    expect(getLine(doc, line).body).toBe(undefined);
  });

  test("should throw and leave the doc as it is when the input is invalid", async () => {
    const { doc, a, b, line } = await setup();
    newShapeStore({ ydoc: doc }).patchEntity(b, { locked: true });
    const before = Y.encodeStateAsUpdate(doc);
    await expect(update(doc, [{ id: a, x: 1 }, { id: "x" }], [])).rejects.toThrow("not found");
    await expect(update(doc, [{ id: b, x: 1 }], [])).rejects.toThrow("locked");
    await expect(update(doc, [{ id: a }, { id: a }], [])).rejects.toThrow("only once");
    await expect(update(doc, [{ id: line, x: 1 }], [])).rejects.toThrow("Lines");
    await expect(update(doc, [], [{ id: a }])).rejects.toThrow("isn't a connector");
    await expect(update(doc, [], [{ id: line, to: a }])).rejects.toThrow("two different shapes");
    await expect(update(doc, [], [{ id: line, to: "x" }])).rejects.toThrow("not found");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });
});

describe("deleteShapesFromSheet", () => {
  async function setup() {
    const doc = new Y.Doc();
    const { shapeIds, connectorIds } = await add(
      doc,
      [
        { ...box, ref: "a", x: 0, y: 0, text: "A" },
        { ...box, ref: "b", x: 300, y: 0 },
      ],
      [{ from: "a", to: "b" }],
    );
    const store = newShapeStore({ ydoc: doc });
    store.addEntity(createShape(getCommonStruct, "group", { id: "g", findex: store.createLastIndex() }));
    store.patchEntity(shapeIds.a, { parentId: "g" });
    return { doc, store, a: shapeIds.a, b: shapeIds.b, line: connectorIds[0] };
  }

  test("should delete shapes with their children, and disconnect lines", async () => {
    const { doc, store, a, b, line } = await setup();
    const appDoc = new Y.Doc();
    Y.applyUpdate(appDoc, Y.encodeStateAsUpdate(doc));

    const res = deleteShapesFromSheet(doc, ["g"]);
    expect(res.deletedIds.sort()).toEqual(["g", a].sort());
    expect(store.getEntities().map((s) => s.id)).toEqual([b, line]);
    expect(getLine(doc, line).pConnection).toBe(undefined);
    expect(getLine(doc, line).qConnection?.id).toBe(b);
    expect(newDocumentStore({ ydoc: doc }).getDocMap()[a]).toBe(undefined);

    expect(hasAnyShape(appDoc, res.deletedIds)).toBe(true);
    Y.applyUpdate(appDoc, res.update);
    expect(hasAnyShape(appDoc, res.deletedIds)).toBe(false);
  });

  test("should delete groups getting empty", async () => {
    const { doc, a } = await setup();
    expect(deleteShapesFromSheet(doc, [a]).deletedIds.sort()).toEqual(["g", a].sort());
  });

  test("should throw when any target is locked or unavailable", async () => {
    const { doc, store, a, b } = await setup();
    store.patchEntity(a, { locked: true });
    expect(() => deleteShapesFromSheet(doc, [b, "g"])).toThrow("locked");
    expect(() => deleteShapesFromSheet(doc, [b, "x"])).toThrow("not found");
    expect(hasAnyShape(doc, [b])).toBe(true);
  });
});

describe("summarizeSheet", () => {
  test("should paginate shapes", async () => {
    const doc = new Y.Doc();
    const inputs = [0, 1, 2].map((i) => ({ ...box, ref: `${i}`, x: i * 200, y: 0 }));
    const { shapeIds } = await add(doc, inputs, []);
    const res0 = summarizeSheet(doc, 0, 2);
    expect(res0.shapes.map((s) => s.id)).toEqual([shapeIds[0], shapeIds[1]]);
    expect(res0.nextOffset).toBe(2);
    const res1 = summarizeSheet(doc, 2, 2);
    expect(res1.shapes.map((s) => s.id)).toEqual([shapeIds[2]]);
    expect(res1.nextOffset).toBe(undefined);
  });
});
