import { getRectCenter } from "okageo";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Shape, Size } from "../models";
import type { DocOutput } from "../models/document";
import { getCommonStruct, getTextRangeRect } from "../shapes";
import type { CapsuleShape } from "../shapes/polygons/capsule";
import { newShapeStore } from "../stores/shapes";
import { applyRangeWidthToLineWord, splitOutputsIntoLineWord } from "../utils/texts/textEditor";
import {
  ADDABLE_SHAPE_TYPES,
  addShapesToSheet,
  type NewShapeInput,
  type ShapeUpdateInput,
  summarizeSheetWithTextIssues,
  updateShapesInSheet,
} from "./sheetContent";
import type { NewTableInput } from "./table";

/**
 * Regards each letter as a square of 10, and wraps text in the same manner as the app.
 */
async function measureText(doc: DocOutput, maxWidth: number): Promise<Size> {
  const length = doc.reduce((n, d) => n + d.insert.length, 0);
  const letters = doc.map((d) => d.insert).join("");
  const widthMap = new Map([...Array(length)].map((_, i) => [i, letters[i] === "\n" ? 0 : 10]));
  const lines = applyRangeWidthToLineWord(splitOutputsIntoLineWord(doc, widthMap), maxWidth).flatMap(([l]) => l);
  const widths = lines.map(([words, list]) => words.flat().reduce((n, [, w]) => n + w, list?.padding ?? 0));
  return { width: Math.max(1, ...widths), height: lines.length * 10 };
}

function add(doc: Y.Doc, shapes: NewShapeInput[], tables?: NewTableInput[]) {
  return addShapesToSheet(doc, measureText, { shapes, tables });
}

function update(doc: Y.Doc, shapes: ShapeUpdateInput[]) {
  return updateShapesInSheet(doc, measureText, { shapes });
}

function getShape(ydoc: Y.Doc, id: string) {
  return newShapeStore({ ydoc }).shapeComposite.shapeMap[id];
}

// The text area is 100 x 40 because of the padding.
const box = { ref: "a", type: "rectangle", x: 0, y: 0, width: 104, height: 44 } as const;

describe("textIssues", () => {
  test("should not report labels when they fit, including wrapped ones", async () => {
    const res = await add(new Y.Doc(), [
      { ...box, text: "0123456789" },
      { ...box, ref: "b", text: "012345 012345 01" },
      { ...box, ref: "c", text: "日本語は、どこでも折り返しできる。" },
      { ...box, ref: "d" },
      { ...box, ref: "e", text: "" },
    ]);
    expect(res.textIssues).toBe(undefined);
  });

  test("should report broken words with bounds sharing the center", async () => {
    const res = await add(new Y.Doc(), [{ ...box, text: "0123456789AB a" }]);
    expect(res.textIssues).toEqual([
      { ref: "a", problems: ["broken_word"], suggestedBounds: { x: -10, y: 0, width: 124, height: 44 } },
    ]);
  });

  test("should report overflow and suggest a taller shape", async () => {
    const res = await add(new Y.Doc(), [
      { ...box, text: "a\nb\nc\nd\ne\nf" },
      { ...box, ref: "ja", text: "あ".repeat(55) },
    ]);
    const suggestedBounds = { x: 0, y: -10, width: 104, height: 64 };
    expect(res.textIssues).toEqual([
      { ref: "a", problems: ["overflow"], suggestedBounds },
      { ref: "ja", problems: ["overflow"], suggestedBounds },
    ]);
  });

  test("should take markers of lists into account", async () => {
    const list = "ordered" as const;
    // Each marker takes 28, and it takes 42 from the 10th one.
    const words = [...Array(12)].map((_, i) => `word${10 + i}`);
    const inputs = [
      { ...box, height: 400, list, text: words.join(" ") },
      { ...box, height: 400, list, ref: "items", text: words.join("\n") },
      { ...box, height: 400, list, ref: "long", text: "01234567" },
      { ...box, height: 400, ref: "plain", text: "01234567" },
    ];
    const res = await add(new Y.Doc(), inputs);
    expect(res.textIssues?.map((i) => [i.ref, i.problems])).toEqual([
      ["items", ["broken_word"]],
      ["long", ["broken_word"]],
    ]);

    const fitted = await add(
      new Y.Doc(),
      inputs.map((input) => ({ ...input, fitText: true })),
    );
    expect(fitted.textIssues).toBe(undefined);
    expect(Object.keys(fitted.fittedBounds!)).toEqual(["items", "long"]);
  });

  test("should respect the text area of each shape type", async () => {
    // 40 x 40 is enough for rectangles.
    const inputs = ADDABLE_SHAPE_TYPES.map((type) => ({
      ...box,
      ref: type,
      type,
      width: 74,
      height: 44,
      text: "0123456",
    }));
    const res = await add(new Y.Doc(), inputs);
    const refs = res.textIssues?.map((i) => i.ref);
    expect(refs).not.toContain("rectangle");
    expect(refs).toEqual(expect.arrayContaining(["rhombus", "ellipse", "triangle", "capsule"]));
  });

  test("should report only shapes affected by the update", async () => {
    const doc = new Y.Doc();
    const long = "0123456789AB";
    const { shapeIds } = await add(doc, [
      { ...box, text: long },
      { ...box, ref: "b", text: "0123456" },
      { ...box, ref: "c", text: "0" },
    ]);
    const { a, b, c } = shapeIds;
    expect((await update(doc, [{ id: a, x: 500, fill: "#ff0000" }])).textIssues).toBe(undefined);
    const res = await update(doc, [
      { id: b, width: 50 },
      { id: c, text: long },
    ]);
    expect(res.textIssues?.map((i) => [i.id, i.problems])).toEqual([
      [b, ["broken_word"]],
      [c, ["broken_word"]],
    ]);

    const fixed = res.textIssues!.map(({ id, suggestedBounds }) => ({ id, ...suggestedBounds }));
    expect((await update(doc, fixed)).textIssues).toBe(undefined);
  });

  test("should be reported when reading, except for cells and texts fitting by themselves", async () => {
    const doc = new Y.Doc();
    const { shapeIds } = await add(
      doc,
      [
        { ...box, text: "0123456789AB" },
        { ...box, ref: "b", text: "0" },
      ],
      [{ ref: "t", x: 0, y: 0, rows: [["0123456789"]], columnWidths: [30] }],
    );
    const res = await summarizeSheetWithTextIssues(doc, measureText, 0, 100);
    expect(res.shapes.filter((s) => s.textIssue).map((s) => s.id)).toEqual([shapeIds.a]);
    expect(res.note).toBe(undefined);

    const failed = await summarizeSheetWithTextIssues(doc, () => Promise.reject(new Error("Not ready")), 0, 100);
    expect(failed.shapes).toHaveLength(3);
    expect(failed.note).toContain("Not ready");
  });
});

describe("fitText", () => {
  test("should grow any type of new shapes from the center only when necessary", async () => {
    const texts = ["0123456789ABCDEF", "a\nb\nc\nd\ne\nf\ng", "0123456789ABCDEF b\nc\nd\ne\nf\ng", "あ".repeat(100)];
    for (const text of texts) {
      const doc = new Y.Doc();
      const inputs = ADDABLE_SHAPE_TYPES.map((type) => ({ ...box, ref: type, type, text, fitText: true }));
      const res = await add(doc, inputs);
      expect(res.textIssues, text).toBe(undefined);
      ADDABLE_SHAPE_TYPES.forEach((type) => {
        const bounds = res.fittedBounds![type];
        expect(getRectCenter(bounds), type).toEqualPoint({ x: 52, y: 22 });
        expect(bounds.width, type).toBeGreaterThanOrEqual(104);
        expect(bounds.height, type).toBeGreaterThanOrEqual(44);
      });
    }

    const res = await add(new Y.Doc(), [{ ...box, text: "0", fitText: true }]);
    expect(res.fittedBounds).toBe(undefined);
  });

  test("should make room for the space before the longest word", async () => {
    const res = await add(new Y.Doc(), [{ ...box, text: "0123456789 0123456789AB", fitText: true }]);
    expect(res.fittedBounds?.a.width).toBe(134);
  });

  test("should keep punctuation marks next to the longest word", async () => {
    const res = await add(new Y.Doc(), [{ ...box, text: "a (0123456789A)?", fitText: true }]);
    expect(res.fittedBounds?.a.width).toBe(124);
  });

  test("should avoid lines consisting of a few letters", async () => {
    const res = await add(new Y.Doc(), [
      { ...box, width: 34, text: "あ".repeat(40), fitText: true },
      { ...box, ref: "short", width: 14, text: "図形a", fitText: true },
      { ...box, ref: "wide", width: 64, text: "あ".repeat(40), fitText: true },
    ]);
    expect(res.fittedBounds?.a).toMatchObject({ width: 54, height: 84 });
    expect(res.fittedBounds?.short).toBe(undefined);
    expect(res.fittedBounds?.wide).toMatchObject({ width: 64, height: 74 });
  });

  test("should keep the ends of capsules round", async () => {
    const doc = new Y.Doc();
    const res = await add(doc, [{ ...box, type: "capsule", text: "0123456789\nb\nc\nd\ne\nf", fitText: true }]);
    const shape = getShape(doc, res.shapeIds.a) as CapsuleShape;
    expect(shape.c0.x * shape.width).toBeCloseTo(shape.height / 2);
  });

  test("should grow existing shapes along with other changes", async () => {
    const doc = new Y.Doc();
    const { shapeIds } = await add(doc, [{ ...box }]);
    const res = await update(doc, [{ id: shapeIds.a, x: 100, text: "0123456789AB", fitText: true }]);
    expect(res.shapes[0].bounds).toEqual({ x: 90, y: 0, width: 124, height: 44 });
    expect(res.textIssues).toBe(undefined);

    // It never shrinks.
    const shrunk = await update(doc, [{ id: shapeIds.a, text: "0", fitText: true }]);
    expect(shrunk.shapes[0].bounds.width).toBe(124);
  });

  test("should grow rotated shapes along their own sides", async () => {
    const doc = new Y.Doc();
    const { shapeIds } = await add(doc, [{ ...box, text: "0123456789AB" }]);
    newShapeStore({ ydoc: doc }).patchEntity(shapeIds.a, { rotation: Math.PI / 6 });
    const read = await summarizeSheetWithTextIssues(doc, measureText, 0, 100);
    expect(read.shapes[0].textIssue).toEqual({ problems: ["broken_word"] });

    await update(doc, [{ id: shapeIds.a, fitText: true }]);
    const shape = getShape(doc, shapeIds.a) as Shape & Size;
    expect(shape.rotation).toBeCloseTo(Math.PI / 6);
    expect(shape.width).toBeCloseTo(124);
    expect(shape.height).toBeCloseTo(44);
    expect(getRectCenter(getTextRangeRect(getCommonStruct, shape)!)).toEqualPoint({ x: 52, y: 22 });
  });

  test("should return connectors following grown shapes", async () => {
    const doc = new Y.Doc();
    const { shapeIds, connectors } = await addShapesToSheet(doc, measureText, {
      shapes: [
        { ...box, text: "0123456789AB" },
        { ...box, ref: "b", x: 300 },
      ],
      connectors: [{ from: "a", to: "b", route: "elbow" }],
    });
    const res = await update(doc, [{ id: shapeIds.a, fitText: true }]);
    expect(res.connectors.map((c) => c.id)).toEqual([connectors[0].id]);
    expect(res.connectors[0].path[0]).toEqualPoint({ x: 114, y: 22 });
  });

  test("should throw an error when the shape can't have text", async () => {
    const doc = new Y.Doc();
    const { shapeIds } = await add(doc, [], [{ ref: "t", x: 0, y: 0, rows: [["a"]] }]);
    await expect(update(doc, [{ id: shapeIds.t, fitText: true }])).rejects.toThrow("can't have text");
  });
});
