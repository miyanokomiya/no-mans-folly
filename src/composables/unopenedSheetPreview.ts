import type { IRectangle } from "okageo";
import type { Sheet } from "../models";
import { isImageAssetShape } from "../shapes/image";
import { newDocumentStore } from "../stores/documents";
import { newShapeStore } from "../stores/shapes";
import type { AssetAPI } from "./assetAPI";
import { type ImageStore, newImageStore } from "./imageStore";
import type { SheetPreview } from "./realtime/core";
import type { RemoteMcpTarget } from "./realtime/remoteMcpTarget";
import { createSheetPreview, getPreviewArea } from "./states/appCanvas/utils/shapeExport";

const IMAGE_TIMEOUT = 5000;
const IMAGE_CONCURRENCY = 6;

type Option = {
  /** Returns the diagram that is open at the moment. */
  getTarget: () => Pick<RemoteMcpTarget, "diagramDoc" | "ready" | "loadSheet" | "assetAPI"> | undefined;
  getSheet: (sheetId: string) => Sheet | undefined;
  /** Images in it are reused, and nothing is added to it. */
  imageStore: ImageStore;
  imageTimeout?: number;
};

/**
 * Renders a copy of the sheet that isn't open. Neither the open sheet nor the storage is changed.
 */
export async function createUnopenedSheetPreview(
  { getTarget, getSheet, imageStore: loadedImageStore, imageTimeout = IMAGE_TIMEOUT }: Option,
  sheetId: string,
  target: { shapeIds?: string[]; area?: IRectangle },
): Promise<SheetPreview> {
  const source = getTarget();
  if (!source?.ready) throw new Error("The app is still loading the diagram. Try again in a few seconds.");

  // The user can delete the sheet or open another diagram at any time.
  function getCurrentSheet(): Sheet {
    const current = getTarget();
    if (current?.diagramDoc !== source!.diagramDoc || current.assetAPI !== source!.assetAPI) {
      throw new Error("The user opened another diagram. Call list_sheets to see what is open now.");
    }
    const sheet = getSheet(sheetId);
    if (!sheet) throw new Error(`Sheet not found: ${sheetId}`);
    return sheet;
  }
  getCurrentSheet();

  const doc = await source.loadSheet(sheetId).catch((e) => {
    throw new Error("The app couldn't load this sheet from the storage.", { cause: e });
  });
  const shapeStore = newShapeStore({ ydoc: doc });
  const documentStore = newDocumentStore({ ydoc: doc });
  try {
    getCurrentSheet();
    const shapeComposite = shapeStore.shapeComposite;
    if (shapeComposite.shapes.length === 0) {
      // They can't be told apart. e.g. guests of a room have only sheets they've opened.
      throw new Error(
        "The sheet is empty, or its content isn't in this browser yet. In the latter case, it's synced when the user opens the sheet.",
      );
    }

    const area = getPreviewArea(shapeComposite, target);
    const images = shapeComposite.getShapesOverlappingRect(shapeComposite.shapes, area).filter(isImageAssetShape);
    const imageStore = newImageStore({ imageDataList: loadedImageStore.getImageDataList() });
    const assetIds = images.flatMap((s) => s.assetId ?? []);
    await loadImages(imageStore, assetIds, source.assetAPI, imageTimeout);

    const preview = await createSheetPreview(
      {
        getShapeComposite: () => shapeComposite,
        getDocumentMap: documentStore.getDocMap,
        getImageStore: () => imageStore,
      },
      { area },
      getCurrentSheet().bgcolor,
    );
    if (!doc.store.pendingStructs && !doc.store.pendingDs) return preview;

    const note = "Some changes in this sheet aren't in this browser yet, so the image can be outdated.";
    return { ...preview, note: preview.note ? `${preview.note} ${note}` : note };
  } finally {
    shapeStore.dispose();
    documentStore.dispose();
    doc.destroy();
  }
}

/**
 * Gives up images that can't be loaded in time.
 */
async function loadImages(imageStore: ImageStore, assetIds: string[], assetAPI: AssetAPI, timeout: number) {
  const queue = Array.from(new Set(assetIds)).filter((id) => !imageStore.getImage(id));
  if (queue.length === 0) return;

  async function loadNext(): Promise<void> {
    const id = queue.shift();
    if (id === undefined) return;
    await imageStore.batchLoad([id], assetAPI);
    return loadNext();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      queue.length = 0;
      resolve();
    }, timeout);
  });
  await Promise.race([Promise.all(Array.from({ length: IMAGE_CONCURRENCY }, loadNext)), deadline]);
  clearTimeout(timer);
}
