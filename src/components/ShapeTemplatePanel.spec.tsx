import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShapeTemplatePanel } from "./ShapeTemplatePanel";
import { AppStateMachineContext, GetAppStateContext } from "../contexts/AppContext";
import { createInitialAppCanvasStateContext } from "../contexts/AppCanvasContext";
import { newImageStore } from "../composables/imageStore";
import { newMemoryAssetAPI } from "../composables/assetAPI";
import { createShape, getCommonStruct } from "../shapes";
import { ImageShape } from "../shapes/image";
import { createTemplateShapeEmbedElement } from "../shapes/utils/shapeTemplateUtil";
import { generateKeyBetween } from "../utils/findex";

// This is read when the module is loaded.
vi.hoisted(() => (process.env.ASSETS_PATH = "https://example.com/"));

describe("ShapeTemplatePanel", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/index.json")
        ? Response.json({ "image.folly.svg": "template.svg" })
        : new Response(getTemplate(["new1.png", "stored.png", "new2.png"])),
    );
    vi.stubGlobal(
      "Image",
      class {
        onload?: () => void;
        set src(_: string) {
          Promise.resolve().then(() => this.onload?.());
        }
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function getTemplate(assetIds: string[]): string {
    const shapes = assetIds.map((assetId) =>
      createShape<ImageShape>(getCommonStruct, "image", { id: assetId, assetId }),
    );
    const images = assetIds.map((id) => `<image id="${id}" href="data:image/png;base64,${btoa(id)}" />`);
    const meta = createTemplateShapeEmbedElement({ shapes, docs: [] }).outerHTML;
    return `<svg xmlns="http://www.w3.org/2000/svg"><def>${images.join("")}</def>${meta}</svg>`;
  }

  async function setup() {
    const imageStore = newImageStore({ imageDataList: [["stored.png", { img: new Image(), type: "image/png" }]] });
    const assetAPI = newMemoryAssetAPI();
    const { saveAsset: saveToMemory } = assetAPI;
    let finishSaving!: (error?: Error) => void;
    const saveAsset = vi.spyOn(assetAPI, "saveAsset").mockImplementation(async (...args) => {
      await new Promise<void>((resolve, reject) => (finishSaving = (e) => (e ? reject(e) : resolve())));
      await saveToMemory(...args);
    });
    // The canvas loads images of added shapes this way.
    const loadErrors = vi.fn();
    const addShapes = vi.fn(async (shapes: ImageShape[]) => {
      const errors = await imageStore.batchLoad(
        shapes.map((s) => s.assetId),
        assetAPI,
      );
      errors?.forEach((id) => loadErrors(id));
    });
    const showToastMessage = vi.fn();
    const ctx = {
      ...createInitialAppCanvasStateContext({
        getTimestamp: Date.now,
        generateUuid: () => crypto.randomUUID(),
        getStyleScheme: vi.fn(),
        getUserSetting: () => ({}),
        patchUserSetting: vi.fn(),
        assetAPI,
      } as any),
      assetAPI,
      getImageStore: () => imageStore,
      getShapeStruct: getCommonStruct,
      createLastIndex: () => generateKeyBetween(null, null),
      addShapes,
      showToastMessage,
    };
    const sm = { watch: () => () => {}, getStateSummary: () => ({ label: "" }), handleEvent: vi.fn() };

    render(
      <GetAppStateContext.Provider value={() => ctx as any}>
        <AppStateMachineContext.Provider value={sm as any}>
          <ShapeTemplatePanel />
        </AppStateMachineContext.Provider>
      </GetAppStateContext.Provider>,
    );
    fireEvent.click(screen.getByText("Misc"));
    const item = await screen.findByAltText("image.folly.svg");
    // The item can appear before its "onload" is set. Items can't be clicked until they are loaded.
    await waitFor(() => {
      fireEvent.load(item);
      expect(item.className).not.toContain("hidden");
    });

    return {
      item,
      imageStore,
      assetAPI,
      saveAsset,
      addShapes,
      loadErrors,
      showToastMessage,
      sm,
      finishSaving: (error?: Error) =>
        act(async () => {
          finishSaving(error);
          await new Promise((resolve) => setTimeout(resolve));
        }),
    };
  }

  function click(item: HTMLElement) {
    fireEvent.pointerDown(item);
    fireEvent.pointerUp(item);
  }

  function getSavedIds({ assetAPI }: Awaited<ReturnType<typeof setup>>) {
    return assetAPI.getAssetList().map(([id]) => id);
  }

  test("should save and load only assets that aren't stored yet when a template is clicked", async () => {
    const target = await setup();
    click(target.item);
    await vi.waitFor(() => expect(target.addShapes).toHaveBeenCalledTimes(1));
    // Images shouldn't be available until they are saved, because exporting SVG needs their files.
    expect(target.imageStore.getImage("new1.png")).toBe(undefined);

    await target.finishSaving();
    expect(target.imageStore.getImage("new1.png")).toBeTruthy();
    expect(target.imageStore.getImage("new2.png")).toBe(undefined);
    await target.finishSaving();
    expect(target.imageStore.getImage("new2.png")).toBeTruthy();

    expect(getSavedIds(target)).toEqual(["new1.png", "new2.png"]);
    expect(await target.assetAPI.getAssetList()[0][1].text()).toBe("new1.png");
    expect(target.loadErrors).not.toHaveBeenCalled();
    expect(target.showToastMessage).not.toHaveBeenCalled();
  });

  test("should save and load only assets that aren't stored yet when a template is dragged", async () => {
    const target = await setup();
    fireEvent.pointerDown(target.item, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(target.item, { clientX: 100, clientY: 0 });
    await vi.waitFor(() => expect(target.sm.handleEvent).toHaveBeenCalledTimes(1));
    expect(target.sm.handleEvent.mock.calls[0][0].data.name).toBe("DroppingNewShape");

    await target.finishSaving();
    await target.finishSaving();
    expect(getSavedIds(target)).toEqual(["new1.png", "new2.png"]);
    expect(target.imageStore.getImage("new1.png")).toBeTruthy();
    expect(target.imageStore.getImage("new2.png")).toBeTruthy();
  });

  test("should keep saving other assets when one of them fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const target = await setup();
    click(target.item);
    await vi.waitFor(() => expect(target.saveAsset).toHaveBeenCalledTimes(1));

    await target.finishSaving(new Error("test"));
    await target.finishSaving();
    expect(getSavedIds(target)).toEqual(["new2.png"]);
    expect(target.imageStore.getImage("new1.png")).toBe(undefined);
    expect(target.imageStore.getImage("new2.png")).toBeTruthy();
    expect(target.showToastMessage.mock.calls).toEqual([[{ text: "Failed to save asset file.", type: "error" }]]);

    // The failed one can be loaded once its file is available.
    vi.spyOn(target.assetAPI, "loadAsset").mockResolvedValue(new Blob());
    await target.imageStore.batchLoad(["new1.png"], target.assetAPI);
    expect(target.imageStore.getImage("new1.png")).toBeTruthy();
  });
});
