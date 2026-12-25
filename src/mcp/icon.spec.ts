import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Size } from "../models";
import type { DocOutput } from "../models/document";
import { newShapeStore } from "../stores/shapes";
import type { LineShape } from "../shapes/line";
import { addShapesToSheet, deleteShapesFromSheet, summarizeSheet, updateShapesInSheet } from "./sheetContent";

const assetId = "sabcdefghijkl.svg";

async function measureText(doc: DocOutput): Promise<Size> {
  return { width: (doc.map((d) => d.insert).join("").length - 1) * 10, height: 10 };
}

function setup() {
  const doc = new Y.Doc();
  const getShapes = () => summarizeSheet(doc, 0, 100).shapes;
  return {
    doc,
    add: (input: Parameters<typeof addShapesToSheet>[2]) => addShapesToSheet(doc, measureText, input),
    update: (input: Parameters<typeof updateShapesInSheet>[2]) => updateShapesInSheet(doc, measureText, input),
    getShapes,
    getShape: (id: string) => getShapes().find((s) => s.id === id)!,
    getLabel: (id: string) => {
      const { parentId } = getShapes().find((s) => s.id === id)!;
      return getShapes().find((s) => s.parentId === parentId && s.type === "text")!;
    },
    getLine: (id: string) => newShapeStore({ ydoc: doc }).getEntity(id) as LineShape,
  };
}

const icon = { ref: "a", assetId, x: 100, y: 100, label: "0123456789" };
const box = { ref: "b", type: "rectangle", width: 50, height: 50 } as const;

describe("icons", () => {
  test("should place the label below the icon, and group them", async () => {
    const { add, getShape, getShapes, getLabel } = setup();
    const res = await add({ icons: [icon, { ref: "plain", assetId, x: 0, y: 0, size: 20 }] });
    expect(getShape(res.shapeIds.a)).toMatchObject({
      type: "image",
      assetId,
      bounds: { x: 100, y: 100, width: 50, height: 50 },
    });
    expect(getLabel(res.shapeIds.a)).toMatchObject({
      text: "0123456789",
      bounds: { x: 75, y: 154, width: 100, height: 10 },
    });
    expect(res.iconBounds).toEqual({
      a: { x: 75, y: 100, width: 100, height: 64 },
      plain: { x: 0, y: 0, width: 20, height: 20 },
    });
    expect(getShape(res.shapeIds.plain).parentId).toBe(undefined);
    expect(getShapes().map((s) => s.type)).toEqual(["group", "image", "text", "image"]);
    await expect(add({ icons: [{ ...icon, label: " " }] })).rejects.toThrow("can't be empty");
    await expect(add({ icons: [{ ref: "a", assetId, label: "a" }] })).rejects.toThrow("x and y are required");
  });

  test("should put whole icons in layouts and groups", async () => {
    const { add, update, getShape, getShapes } = setup();
    const icons = ["a", "b", "c"].map((ref) => ({ ref, assetId, label: "0123456789" }));
    const res = await add({
      icons: [...icons, { ...icon, ref: "d" }, { ...icon, ref: "e", x: 300 }],
      layouts: [{ ref: "row", direction: "row", x: 0, y: 0, members: ["a", "b"] }],
      addToLayouts: [],
      groups: [{ ref: "g", members: ["d", "e"] }],
    }).catch((e) => e);
    // "c" isn't in any layout
    expect(res.message).toContain("x and y are required for shapes that aren't members of a layout: c");

    const { shapeIds, iconBounds, layoutBounds } = await add({
      icons: [icons[0], icons[1], { ...icon, ref: "d" }, { ...icon, ref: "e", x: 300 }],
      layouts: [{ ref: "row", direction: "row", x: 0, y: 0, members: ["a", "b"] }],
      groups: [{ ref: "g", members: ["d", "e"] }],
    });
    expect(iconBounds!.a).toEqual({ x: 0, y: 0, width: 100, height: 64 });
    expect(iconBounds!.b).toEqual({ x: 120, y: 0, width: 100, height: 64 });
    expect(layoutBounds).toEqual({ row: { x: 0, y: 0, width: 220, height: 64 } });
    expect(getShape(shapeIds.b).bounds).toEqual({ x: 145, y: 0, width: 50, height: 50 });
    expect(getShape(getShape(shapeIds.d).parentId!).parentId).toBe(shapeIds.g);

    await update({ layouts: [{ id: shapeIds.row, members: [shapeIds.b, shapeIds.a] }] });
    expect(getShape(shapeIds.b).bounds.x).toBe(25);
    expect(getShape(shapeIds.a).bounds.x).toBe(145);
    expect(getShapes().filter((s) => s.parentId === shapeIds.row)).toHaveLength(2);
  });

  test("should update the icon and its label together", async () => {
    const { add, update, getShape, getLabel } = setup();
    const { shapeIds } = await add({ icons: [icon, { ref: "plain", assetId, x: 0, y: 0 }] });
    const id = shapeIds.a;
    const moved = await update({ shapes: [{ id, x: 200 }] });
    expect(moved.shapes[0]).toEqual({
      id,
      bounds: { x: 200, y: 100, width: 50, height: 50 },
      boundsWithLabel: { x: 175, y: 100, width: 100, height: 64 },
    });

    await update({ shapes: [{ id, width: 70 }] });
    expect(getShape(id).bounds).toEqual({ x: 190, y: 100, width: 70, height: 70 });
    expect(getLabel(id).bounds).toEqual({ x: 175, y: 174, width: 100, height: 10 });

    await update({ shapes: [{ id, y: 0, text: "0123", bold: true }] });
    expect(getShape(id).bounds).toEqual({ x: 190, y: 0, width: 70, height: 70 });
    expect(getLabel(id)).toMatchObject({ text: "0123", bold: true, bounds: { x: 205, y: 74, width: 40, height: 10 } });

    await expect(update({ shapes: [{ id: shapeIds.plain, text: "a" }] })).rejects.toThrow("doesn't have a label");
    await update({ shapes: [{ id: shapeIds.plain, x: 10, width: 30, height: 30 }] });
    expect(getShape(shapeIds.plain).bounds).toEqual({ x: 10, y: 0, width: 30, height: 30 });
  });

  test("should delete the label along with the icon", async () => {
    const { doc, add, getShapes } = setup();
    const { shapeIds } = await add({ icons: [icon] });
    expect(deleteShapesFromSheet(doc, [shapeIds.a]).deletedIds).toHaveLength(3);
    expect(getShapes()).toEqual([]);
  });
});

describe("connectors of icons", () => {
  test.each([
    ["right", { x: 400, y: 100 }, false],
    ["above", { x: 100, y: -200 }, false],
    ["below", { x: 100, y: 400 }, true],
    ["lower right through the label", { x: 200, y: 250 }, true],
  ])("should avoid the label when the other end is %s", async (_, p, onLabel) => {
    const { add, getShape, getLabel, getLine } = setup();
    const { shapeIds } = await add({
      icons: [icon],
      shapes: [{ ...box, ...p }],
      connectors: [
        { ref: "from", from: "a", to: "b" },
        { ref: "to", from: "b", to: "a" },
      ],
    });
    const attachedId = onLabel ? getLabel(shapeIds.a).id : shapeIds.a;
    expect(getLine(shapeIds.from).pConnection?.id).toBe(attachedId);
    expect(getLine(shapeIds.to).qConnection?.id).toBe(attachedId);
    // The icon is reported regardless of the shape that connectors are attached to.
    expect(getShape(shapeIds.from).from).toBe(shapeIds.a);
    expect(getShape(shapeIds.to).to).toBe(shapeIds.a);
  });

  test("should attach elbow connectors to the bottom of the label", async () => {
    const { add, update, getShape, getLabel } = setup();
    const { shapeIds, connectors } = await add({
      icons: [icon],
      shapes: [{ ...box, x: 100, y: 400 }],
      connectors: [{ ref: "l", from: "a", to: "b", route: "elbow" }],
    });
    expect(connectors[0].path[0]).toEqual({ x: 125, y: 164 });

    await update({ connectors: [{ id: shapeIds.l, fromSide: "right" }] });
    expect(getShape(shapeIds.l).path![0]).toEqual({ x: 150, y: 125 });
    await update({ connectors: [{ id: shapeIds.l, from: getLabel(shapeIds.a).id, fromSide: "bottom" }] });
    expect(getShape(shapeIds.l).path![0]).toEqual({ x: 125, y: 164 });
    await expect(update({ connectors: [{ id: shapeIds.l, to: shapeIds.a }] })).rejects.toThrow("two different shapes");
  });

  test("should choose the end after layouts place icons", async () => {
    const { add, getLabel, getLine } = setup();
    const { shapeIds } = await add({
      icons: ["a", "b"].map((ref) => ({ ref, assetId, label: "0123456789" })),
      layouts: [{ ref: "column", direction: "column", x: 0, y: 0, gap: 60, members: ["a", "b"] }],
      connectors: [{ ref: "l", from: "a", to: "b" }],
    });
    const line = getLine(shapeIds.l);
    expect(line.pConnection?.id).toBe(getLabel(shapeIds.a).id);
    expect(line.qConnection?.id).toBe(shapeIds.b);
    expect(line.p.y).toBeCloseTo(64);
    expect(line.q.y).toBeCloseTo(124);
  });
});
