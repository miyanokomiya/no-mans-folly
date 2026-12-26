import { newCallback } from "../utils/stateful/reactives";
import { AssetAPI } from "./assetAPI";

export interface ImageData {
  img: HTMLImageElement;
  type: "image/png" | "image/svg+xml" | string;
}

type Option = {
  imageDataList?: [string, ImageData][];
};

export function newImageStore(option?: Option) {
  const imageMap = new Map<string, ImageData>(option?.imageDataList ?? []);
  const callback = newCallback<[string, HTMLImageElement]>();
  const processing = new Set<string>();

  function clear() {
    imageMap.clear();
  }

  function replaceImageData(imageDataList: [string, ImageData][]) {
    clear();
    imageDataList.forEach(([assetId, imageData]) => {
      imageMap.set(assetId, imageData);
    });
  }

  function getImageStoreCache(): ImageStore {
    return newImageStore({ imageDataList: Array.from(imageMap.entries()) });
  }

  function getImageDataList(): [string, ImageData][] {
    return Array.from(imageMap.entries());
  }

  function getMergedImageStores(src: ImageStore): ImageStore {
    return newImageStore({ imageDataList: getImageDataList().concat(src.getImageDataList()) });
  }

  /**
   * When SVG doesn't have "xmlns:xlink" attribute, it can't be drawn by Canvas API's "drawImage".
   * Doing "document.body.appendChild(img)" can be a workaround though, not sure if it's worth doing.
   */
  function loadFromFile(assetId: string, file: File | Blob): Promise<HTMLImageElement> {
    const type = file.type;
    const objectURL = URL.createObjectURL(file);
    const img = new Image();

    processing.add(assetId);
    return new Promise((resolve, reject) => {
      img.onload = () => {
        URL.revokeObjectURL(objectURL);
        processing.delete(assetId);
        imageMap.set(assetId, { img, type });
        resolve(img);
        callback.dispatch([assetId, img]);
      };
      img.onerror = (e) => {
        URL.revokeObjectURL(objectURL);
        processing.delete(assetId);
        reject(e);
      };
      img.src = objectURL;
    });
  }

  async function lazyLoadFromFile<T extends File | Blob>(assetId: string, loadFn: () => Promise<T>): Promise<T> {
    processing.add(assetId);
    try {
      const file = await loadFn();
      await loadFromFile(assetId, file);
      return file;
    } finally {
      // Let the image be loaded again when something goes wrong.
      processing.delete(assetId);
    }
  }

  /**
   * Returns error id list when there is any.
   */
  async function batchLoad(assetIds: (string | undefined)[], assetAPI: AssetAPI): Promise<string[] | undefined> {
    const errors: Set<string> = new Set();

    for (const assetId of assetIds) {
      if (assetId && !processing.has(assetId) && !imageMap.has(assetId)) {
        try {
          processing.add(assetId);
          const file = await assetAPI.loadAsset(assetId, true);
          if (file) {
            await loadFromFile(assetId, file);
          } else {
            errors.add(assetId);
          }
        } catch (e) {
          console.warn(e);
          errors.add(assetId);
        } finally {
          processing.delete(assetId);
        }
      }
    }

    return Array.from(errors);
  }

  function getImage(assetId: string): HTMLImageElement | undefined {
    return getImageData(assetId)?.img;
  }

  function getImageData(assetId: string): ImageData | undefined {
    return imageMap.get(assetId);
  }

  function removeImage(assetId: string) {
    return imageMap.delete(assetId);
  }

  return {
    loadFromFile,
    lazyLoadFromFile,
    batchLoad,
    getImage,
    getImageData,
    removeImage,
    clear,
    replaceImageData,
    getImageStoreCache,
    watch: callback.bind,
    getImageDataList,
    getMergedImageStores,
  };
}
export type ImageStore = ReturnType<typeof newImageStore>;

/**
 * "wait" waits for the images to be loaded, for up to "timeout" from the first call for each image.
 * => Images that can't be loaded don't delay every call.
 */
export function newImageWaiter(imageStore: Pick<ImageStore, "getImage" | "watch">, timeout = 5000) {
  const deadlines = new Map<string, number>();
  const listeners = new Set<(id: string) => void>();
  // Loaded images can be dropped and loaded again later.
  const dispose = imageStore.watch(([id]) => {
    deadlines.delete(id);
    listeners.forEach((fn) => fn(id));
  });

  function wait(assetIds: string[]): Promise<void> {
    const now = Date.now();
    const missing = new Set(assetIds.filter((id) => !imageStore.getImage(id)));
    missing.forEach((id) => {
      if (!deadlines.has(id)) deadlines.set(id, now + timeout);
      if (deadlines.get(id)! <= now) missing.delete(id);
    });
    if (missing.size === 0) return Promise.resolve();

    return new Promise((resolve) => {
      function finish() {
        clearTimeout(timer);
        listeners.delete(handleLoad);
        resolve();
      }
      function handleLoad(id: string) {
        missing.delete(id);
        if (missing.size === 0) finish();
      }
      const timer = setTimeout(finish, Math.max(...Array.from(missing, (id) => deadlines.get(id)!)) - now);
      listeners.add(handleLoad);
    });
  }

  return { wait, dispose };
}
