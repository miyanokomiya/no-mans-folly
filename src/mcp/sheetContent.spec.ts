import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { ADDABLE_SHAPE_TYPES, addShapesToSheet, hasAllShapes, summarizeSheet } from "./sheetContent";
import { newShapeStore } from "../stores/shapes";
import { newDocumentStore } from "../stores/documents";
import { LineShape } from "../shapes/line";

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
    expect(hasAllShapes(appDoc, [res.shapeIds.b])).toBe(false);
    Y.applyUpdate(appDoc, res.update);
    expect(hasAllShapes(appDoc, [res.shapeIds.b])).toBe(true);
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
