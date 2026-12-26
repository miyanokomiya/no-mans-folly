import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Shape } from "../models";
import { createShape, getCommonStruct } from "../shapes";
import type { ImageShape } from "../shapes/image";
import type { RectangleShape } from "../shapes/rectangle";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import { newMemoryAssetAPI } from "./assetAPI";
import { newImageStore } from "./imageStore";
import type { AppCanvasStateContext } from "./states/appCanvas/core";
import { createSheetPreview } from "./states/appCanvas/utils/shapeExport";
import { createUnopenedSheetPreview } from "./unopenedSheetPreview";

// Canvases aren't available in this environment.
vi.mock("./states/appCanvas/utils/shapeExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./states/appCanvas/utils/shapeExport")>()),
  createSheetPreview: vi.fn(),
}));
type PreviewContext = Pick<AppCanvasStateContext, "getShapeComposite" | "getDocumentMap" | "getImageStore">;

function getRect(id: string, x = 0): Shape {
  return createShape<RectangleShape>(getCommonStruct, "rectangle", { id, p: { x, y: 0 }, width: 10, height: 10 });
}
function getImage(id: string, x = 0): Shape {
  const arg = { id, assetId: `${id}.png`, p: { x, y: 0 }, width: 10, height: 10 };
  return createShape<ImageShape>(getCommonStruct, "image", arg);
}

function setup(shapes: Shape[] = [getRect("a")]) {
  const doc = new Y.Doc();
  newShapeStore({ ydoc: doc }).addEntities(shapes);
  newDocumentStore({ ydoc: doc }).addDoc("a", [{ insert: "text\n" }]);
  const destroy = vi.spyOn(doc, "destroy");

  const assetAPI = newMemoryAssetAPI();
  const target = { diagramDoc: new Y.Doc(), ready: true, loadSheet: vi.fn(async (_: string) => doc), assetAPI };
  const sheets = new Map([["t", { id: "t", findex: "a", name: "T", bgcolor: { r: 1, g: 2, b: 3, a: 1 } }]]);
  const imageStore = newImageStore();
  const option = { getTarget: () => target, getSheet: (id: string) => sheets.get(id), imageStore, imageTimeout: 50 };

  const rendered: { text?: unknown; images: string[]; shapeIds: string[]; area: unknown; bgcolor: unknown }[] = [];
  vi.mocked(createSheetPreview).mockImplementation(async (ctx: PreviewContext, { area }, bgcolor) => {
    rendered.push({
      shapeIds: ctx.getShapeComposite().shapes.map((s) => s.id),
      text: ctx.getDocumentMap()["a"],
      images: ctx
        .getImageStore()
        .getImageDataList()
        .map(([id]) => id),
      area,
      bgcolor,
    });
    return { data: "aa", mimeType: "image/png", area: area!, scale: 1, size: { width: 1, height: 1 } };
  });
  return { doc, destroy, assetAPI, target, sheets, imageStore, option, rendered };
}

beforeEach(() => {
  vi.stubGlobal(
    "Image",
    class {
      onload?: () => void;
      set src(_: string) {
        setTimeout(() => this.onload?.());
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(createSheetPreview).mockReset();
});

describe("createUnopenedSheetPreview", () => {
  test("should render the loaded copy, and discard it", async () => {
    const { target, option, rendered, destroy } = setup();
    const area = { x: 1, y: 2, width: 3, height: 4 };
    const res = await createUnopenedSheetPreview(option, "t", { area });
    expect(res).toMatchObject({ data: "aa", area });
    expect(res.note).toBe(undefined);
    expect(target.loadSheet).toHaveBeenCalledWith("t");
    expect(rendered).toEqual([
      { shapeIds: ["a"], text: [{ insert: "text\n" }], images: [], area, bgcolor: { r: 1, g: 2, b: 3, a: 1 } },
    ]);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  test("should load images in the area without changing the image store of the open sheet", async () => {
    const { option, rendered, assetAPI, imageStore } = setup([getImage("a"), getImage("b"), getImage("c", 1000)]);
    await imageStore.loadFromFile("a.png", new Blob([]));
    const loadAsset = vi.spyOn(assetAPI, "loadAsset");
    for (const id of ["a", "b", "c"]) await assetAPI.saveAsset(`${id}.png`, new Blob([]));

    await createUnopenedSheetPreview(option, "t", { shapeIds: ["a"] });
    expect(rendered[0].images).toEqual(["a.png", "b.png"]);
    expect(loadAsset.mock.calls.map(([id]) => id)).toEqual(["b.png"]);
    expect(imageStore.getImageDataList().map(([id]) => id)).toEqual(["a.png"]);
  });

  test("should give up images that can't be loaded in time", async () => {
    const { option, rendered, assetAPI } = setup([getImage("a"), getImage("b"), getImage("c")]);
    await assetAPI.saveAsset("b.png", new Blob([]));
    const loadAsset = assetAPI.loadAsset;
    assetAPI.loadAsset = (id) => (id === "a.png" ? new Promise(() => {}) : loadAsset(id));
    await createUnopenedSheetPreview(option, "t", {});
    expect(rendered[0].images).toEqual(["b.png"]);
  });

  test("should tell when the sheet can't be shown", async () => {
    const { option, target, destroy } = setup([]);
    const preview = (id = "t", shapeIds?: string[]) => createUnopenedSheetPreview(option, id, { shapeIds });
    await expect(preview("u")).rejects.toThrow("Sheet not found: u");
    expect(target.loadSheet).not.toHaveBeenCalled();
    await expect(preview("t", ["x"])).rejects.toThrow("isn't in this browser yet");
    expect(destroy).toHaveBeenCalledTimes(1);

    target.loadSheet.mockRejectedValueOnce(new Error("offline"));
    await expect(preview()).rejects.toThrow("couldn't load this sheet");
    target.ready = false;
    await expect(preview()).rejects.toThrow("still loading");
    expect(createSheetPreview).not.toHaveBeenCalled();
  });

  test("should tell when shapes don't exist", async () => {
    const { option } = setup();
    await expect(createUnopenedSheetPreview(option, "t", { shapeIds: ["x"] })).rejects.toThrow("Shape not found: x");
  });

  test("should stop when the sheet is deleted or another diagram opens while loading", async () => {
    const { option, target, sheets, doc, destroy } = setup();
    target.loadSheet.mockImplementationOnce(async () => {
      target.diagramDoc = new Y.Doc();
      return doc;
    });
    // The target is replaced as a whole in the app.
    const getTarget = () => ({ ...target });
    await expect(createUnopenedSheetPreview({ ...option, getTarget }, "t", {})).rejects.toThrow("another diagram");

    target.loadSheet.mockImplementationOnce(async () => {
      sheets.clear();
      return doc;
    });
    await expect(createUnopenedSheetPreview({ ...option, getTarget }, "t", {})).rejects.toThrow("Sheet not found");
    expect(destroy).toHaveBeenCalledTimes(2);
  });

  test("should tell when some changes haven't arrived", async () => {
    const { option, doc } = setup();
    const src = new Y.Doc();
    src.getMap("a").set("a", 1);
    const vector = Y.encodeStateVector(src);
    src.getMap("a").set("b", 1);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(src, vector));
    expect((await createUnopenedSheetPreview(option, "t", {})).note).toContain("can be outdated");
  });
});
