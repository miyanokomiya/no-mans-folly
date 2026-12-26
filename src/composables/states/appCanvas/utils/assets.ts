import { AppCanvasStateContext } from "../core";

/**
 * Saves assets that aren't in the image store yet, then loads them.
 * Call this before adding shapes referring to them. It doesn't have to be awaited.
 * => All assets are reserved in the image store synchronously.
 *    Otherwise, adding the shapes would try to load files that haven't been saved yet.
 */
export async function saveAndLoadAssets(
  ctx: Pick<AppCanvasStateContext, "assetAPI" | "getImageStore" | "showToastMessage">,
  assets: [id: string, Blob][],
): Promise<void> {
  const imageStore = ctx.getImageStore();
  const unstored = assets.filter(([id]) => !imageStore.getImage(id));

  let saving: Promise<void> = Promise.resolve();
  const promises = unstored.map(async ([id, blob]) => {
    let saved = false;
    const save = async () => {
      await ctx.assetAPI.saveAsset(id, blob);
      saved = true;
    };
    try {
      await imageStore.lazyLoadFromFile(id, async () => {
        // Save assets one by one, even when some of them fail.
        const current = saving.then(save);
        saving = current.catch(() => {});
        await current;
        return blob;
      });
    } catch (e) {
      console.error(e);
      ctx.showToastMessage(
        saved
          ? { text: "Failed to load asset files.", type: "warn" }
          : { text: "Failed to save asset file.", type: "error" },
      );
    }
  });
  await Promise.all(promises);
}
