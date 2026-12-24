import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  ADDABLE_SHAPE_TYPES,
  addShapesToSheet,
  deleteShapesFromSheet,
  hasAnyShape,
  hasChangesOf,
  summarizeSheet,
  updateShapesInSheet,
} from "./sheetContent";
import { newShapeStore } from "../stores/shapes";
import { newDocumentStore } from "../stores/documents";
import { LineShape } from "../shapes/line";
import { createShape, getCommonStruct } from "../shapes";

const box = { type: "rectangle", width: 100, height: 50 } as const;

function getLine(ydoc: Y.Doc, id: string): LineShape {
  return newShapeStore({ ydoc }).getEntity(id) as LineShape;
}

describe("addShapesToSheet", () => {
  test("should add shapes with the specified bounds regardless of their types", () => {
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
    const res = addShapesToSheet(doc, inputs, []);
    const summary = summarizeSheet(doc, 0, 100);
    expect(summary.total).toBe(inputs.length);
    summary.shapes.forEach((s, i) => {
      expect(s.id).toBe(res.shapeIds[inputs[i].ref]);
      expect(s.type).toBe(inputs[i].type);
      expect(s.text, s.type).toBe(inputs[i].type);
      expect(s.bounds, s.type).toEqual({ x: i * 200, y: 10, width: 120, height: 60 });
    });
  });

  test("should attach connectors to the outlines of new shapes and existing ones", () => {
    const doc = new Y.Doc();
    const res0 = addShapesToSheet(doc, [{ ...box, ref: "a", x: 0, y: 0 }], []);
    const a = res0.shapeIds.a;
    const res1 = addShapesToSheet(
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

  test("should return the update that applies to the original doc and place new shapes in front", () => {
    const doc = new Y.Doc();
    const original = addShapesToSheet(doc, [{ ...box, ref: "a", x: 0, y: 0 }], []);
    const appDoc = new Y.Doc();
    Y.applyUpdate(appDoc, Y.encodeStateAsUpdate(doc));

    const res = addShapesToSheet(doc, [{ ...box, ref: "b", x: 300, y: 0, text: "line1\n\nline3" }], []);
    expect(hasChangesOf(appDoc, doc)).toBe(false);
    Y.applyUpdate(appDoc, res.update);
    expect(hasChangesOf(appDoc, doc)).toBe(true);
    expect(summarizeSheet(appDoc, 0, 10).shapes.map((s) => s.id)).toEqual([original.shapeIds.a, res.shapeIds.b]);

    const doc1 = newDocumentStore({ ydoc: appDoc }).getDocMap()[res.shapeIds.b];
    expect(doc1.map((d) => d.insert).join("")).toBe("line1\n\nline3\n");
    expect(doc1.at(-1)?.attributes).toEqual({ direction: "middle", align: "center" });
  });

  test("should apply colors", () => {
    const doc = new Y.Doc();
    addShapesToSheet(doc, [{ ...box, ref: "a", x: 0, y: 0, fill: "#ff0010", stroke: "none" }], []);
    const [a] = summarizeSheet(doc, 0, 10).shapes;
    expect(a.fill).toBe("#ff0010");
    expect(a.stroke).toBe(undefined);
  });

  test("should throw and leave the doc as it is when the input is invalid", () => {
    const doc = new Y.Doc();
    const a = { ...box, ref: "a", x: 0, y: 0 };
    const b = { ...box, ref: "b", x: 300, y: 0 };
    expect(() => addShapesToSheet(doc, [a], [{ from: "a", to: "x" }])).toThrow("not found: x");
    expect(() => addShapesToSheet(doc, [a, a], [])).toThrow("unique");
    expect(() => addShapesToSheet(doc, [a], [{ from: "a", to: "a" }])).toThrow("two different shapes");
    expect(summarizeSheet(doc, 0, 10).total).toBe(0);

    const { connectorIds } = addShapesToSheet(doc, [a, b], [{ from: "a", to: "b" }]);
    expect(() => addShapesToSheet(doc, [{ ...a, ref: "c" }], [{ from: "c", to: connectorIds[0] }])).toThrow("lines");
  });
});

describe("updateShapesInSheet", () => {
  function setup() {
    const doc = new Y.Doc();
    const { shapeIds, connectorIds } = addShapesToSheet(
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

  test("should move and resize shapes along with connected lines", () => {
    const { doc, a, b, line } = setup();
    const res = updateShapesInSheet(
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

  test("should move children along with their group", () => {
    const { doc, a, c } = setup();
    const store = newShapeStore({ ydoc: doc });
    store.addEntity(createShape(getCommonStruct, "group", { id: "g", findex: store.createLastIndex() }));
    store.patchEntities({ [a]: { parentId: "g" }, [c]: { parentId: "g" } });
    const res = updateShapesInSheet(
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

  test("should update styles and keep unspecified ones", () => {
    const { doc, b } = setup();
    updateShapesInSheet(doc, [{ id: b, fill: "#445566" }], []);
    const get = () => summarizeSheet(doc, 0, 10).shapes.find((s) => s.id === b)!;
    expect([get().fill, get().stroke]).toEqual(["#445566", "#112233"]);
    updateShapesInSheet(doc, [{ id: b, fill: "none" }], []);
    expect(get().fill).toBe(undefined);
    updateShapesInSheet(doc, [{ id: b, fill: "#000000" }], []);
    expect(get().fill).toBe("#000000");
  });

  test("should replace text and inherit its style", () => {
    const { doc, a } = setup();
    const store = newDocumentStore({ ydoc: doc });
    store.patchDoc(a, [
      { retain: 1, attributes: { bold: true } },
      { retain: 1, attributes: { align: "left" } },
    ]);
    updateShapesInSheet(doc, [{ id: a, text: "B\nC" }], []);
    const block = { align: "left", direction: "middle" };
    expect(store.getDocMap()[a]).toEqual([
      { insert: "B", attributes: { bold: true } },
      { insert: "\n", attributes: block },
      { insert: "C", attributes: { bold: true } },
      { insert: "\n", attributes: block },
    ]);
    updateShapesInSheet(doc, [{ id: a, text: "" }], []);
    expect(store.getDocMap()[a]).toEqual([{ insert: "\n", attributes: block }]);
  });

  test("should update connectors", () => {
    const { doc, a, c, line } = setup();
    updateShapesInSheet(
      doc,
      [],
      [{ id: line, to: c, route: "elbow", startHead: "dot", endHead: "none", stroke: "#ff0000" }],
    );
    const updated = getLine(doc, line);
    expect(updated.pConnection?.id).toBe(a);
    expect(updated.qConnection?.id).toBe(c);
    expect(updated.lineType).toBe("elbow");
    expect(updated.body?.length).toBeGreaterThan(0);
    expect(updated.pHead?.type).toBe("dot_filled");
    expect(updated.qHead).toBe(undefined);
    expect(updated.stroke).toMatchObject({ color: { r: 255, g: 0, b: 0 }, width: 2 });

    updateShapesInSheet(doc, [], [{ id: line, route: "straight" }]);
    expect(getLine(doc, line).lineType).toBe(undefined);
    expect(getLine(doc, line).body).toBe(undefined);
  });

  test("should throw and leave the doc as it is when the input is invalid", () => {
    const { doc, a, b, line } = setup();
    newShapeStore({ ydoc: doc }).patchEntity(b, { locked: true });
    const before = Y.encodeStateAsUpdate(doc);
    expect(() => updateShapesInSheet(doc, [{ id: a, x: 1 }, { id: "x" }], [])).toThrow("not found");
    expect(() => updateShapesInSheet(doc, [{ id: b, x: 1 }], [])).toThrow("locked");
    expect(() => updateShapesInSheet(doc, [{ id: a }, { id: a }], [])).toThrow("only once");
    expect(() => updateShapesInSheet(doc, [{ id: line, x: 1 }], [])).toThrow("Lines");
    expect(() => updateShapesInSheet(doc, [], [{ id: a }])).toThrow("isn't a connector");
    expect(() => updateShapesInSheet(doc, [], [{ id: line, to: a }])).toThrow("two different shapes");
    expect(() => updateShapesInSheet(doc, [], [{ id: line, to: "x" }])).toThrow("not found");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });
});

describe("deleteShapesFromSheet", () => {
  function setup() {
    const doc = new Y.Doc();
    const { shapeIds, connectorIds } = addShapesToSheet(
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

  test("should delete shapes with their children, and disconnect lines", () => {
    const { doc, store, a, b, line } = setup();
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

  test("should delete groups getting empty", () => {
    const { doc, a } = setup();
    expect(deleteShapesFromSheet(doc, [a]).deletedIds.sort()).toEqual(["g", a].sort());
  });

  test("should throw when any target is locked or unavailable", () => {
    const { doc, store, a, b } = setup();
    store.patchEntity(a, { locked: true });
    expect(() => deleteShapesFromSheet(doc, [b, "g"])).toThrow("locked");
    expect(() => deleteShapesFromSheet(doc, [b, "x"])).toThrow("not found");
    expect(hasAnyShape(doc, [b])).toBe(true);
  });
});

describe("summarizeSheet", () => {
  test("should paginate shapes", () => {
    const doc = new Y.Doc();
    const inputs = [0, 1, 2].map((i) => ({ ...box, ref: `${i}`, x: i * 200, y: 0 }));
    const { shapeIds } = addShapesToSheet(doc, inputs, []);
    const res0 = summarizeSheet(doc, 0, 2);
    expect(res0.shapes.map((s) => s.id)).toEqual([shapeIds[0], shapeIds[1]]);
    expect(res0.nextOffset).toBe(2);
    const res1 = summarizeSheet(doc, 2, 2);
    expect(res1.shapes.map((s) => s.id)).toEqual([shapeIds[2]]);
    expect(res1.nextOffset).toBe(undefined);
  });
});
