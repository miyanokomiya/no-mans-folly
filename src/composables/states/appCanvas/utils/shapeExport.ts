import { createZip } from "littlezipper";
import { IRectangle } from "okageo";
import { Color } from "../../../../models";
import { rednerRGBA } from "../../../../utils/color";
import { expandRect, getIntRectFromFloatRect } from "../../../../utils/geometry";
import { addSuffixToAvoidDuplication } from "../../../../utils/text";
import { getAllFrameGroupShapes, getAllFrameShapes, getFrameTree, renderFrameNames } from "../../../frame";
import { createPreviewCanvas, getPreviewImageSize, newImageBuilder, newSVGImageBuilder } from "../../../imageBuilder";
import {
  escapeFilename,
  getExportParamsForSelectedRange,
  getExportParamsForSelectedShapes,
  saveFileInWeb,
} from "../../../shapeExport";
import { ImageStore, newImageStore } from "../../../imageStore";
import { isImageAssetShape } from "../../../../shapes/image";
import { ShapeComposite } from "../../../shapeComposite";
import { newShapeRenderer } from "../../../shapeRenderer";
import { newShapeSVGRenderer } from "../../../shapeSVGRenderer";
import { SheetPreview } from "../../../realtime/core";
import { AppCanvasStateContext } from "../core";
import { TreeNode } from "../../../../utils/tree";
import { getSheetThumbnailFileName } from "../../../../utils/fileAccess";

type ZipItem = [name: string, ext: string, Uint8Array];

async function saveZipAsFile(name: string, items: ZipItem[]) {
  const names = addSuffixToAvoidDuplication(items.map(([name]) => name));
  const zip = await createZip(
    items.map(([, ext, data], i) => ({ path: `${names[i]}.${ext}`, data })),
    true,
  );
  const blob = new Blob([zip as unknown as ArrayBuffer], { type: "application/x-zip" });
  const url = URL.createObjectURL(blob);
  saveFileInWeb(url, name);
  URL.revokeObjectURL(url);
}

export interface ExportFrameOptions {
  imageType: "png" | "svg" | "folly-svg" | "print";
  hideFrame?: boolean;
  sequencePrefix?: boolean;
  hideNameOnPrint?: boolean;
  roundFloat?: boolean;
}

export async function exportFrameAsPNG(
  ctx: AppCanvasStateContext,
  frameIdSet: Set<string>,
  onProgress: (progress: number) => void,
  options: Pick<ExportFrameOptions, "hideFrame" | "sequencePrefix">,
) {
  if (frameIdSet.size === 0) return;

  onProgress(0);
  const shapeComposite = ctx.getShapeComposite();
  const frames = getAllFrameShapes(shapeComposite);

  const frameGroups = getAllFrameGroupShapes(shapeComposite);
  const excludeIdSet = new Set(frameGroups.map((f) => f.id));
  if (options.hideFrame) {
    frames.forEach((f) => excludeIdSet.add(f.id));
  }

  const indexTextMap = getFrameIndexTextMap(getFrameTree(shapeComposite));
  const ext = "png";
  const items: ZipItem[] = [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (!frameIdSet.has(frame.id)) continue;

    const info = getExportParamsForSelectedRange(shapeComposite, [frame.id], excludeIdSet);
    const renderer = newShapeRenderer({
      shapeComposite: info.targetShapeComposite,
      getDocumentMap: ctx.getDocumentMap,
      imageStore: ctx.getImageStore(),
    });
    const builder = newImageBuilder({ render: renderer.render, range: info.range });

    const prefix = options.sequencePrefix ? `${indexTextMap.get(frame.id)}_` : "";
    const name = `${prefix}${escapeFilename(frame.name)}`;

    if (frameIdSet.size === 1) {
      saveFileInWeb(builder.toDataURL(), `${name}.${ext}`);
      return;
    }

    const blob = await builder.toBlob();
    const buffer = await blob.arrayBuffer();
    items.push([name, ext, new Uint8Array(buffer)]);
    onProgress(items.length / frameIdSet.size);
  }

  await saveZipAsFile("frames-png.zip", items);
}

export async function exportFrameAsSVG(
  ctx: AppCanvasStateContext,
  frameIdSet: Set<string>,
  onProgress: (progress: number) => void,
  withMeta: boolean,
  options: Pick<ExportFrameOptions, "hideFrame" | "sequencePrefix" | "roundFloat">,
) {
  if (frameIdSet.size === 0) return;

  onProgress(0);
  const shapeComposite = ctx.getShapeComposite();
  const frames = getAllFrameShapes(shapeComposite);

  const frameGroups = getAllFrameGroupShapes(shapeComposite);
  const excludeIdSet = new Set(frameGroups.map((f) => f.id));
  if (options.hideFrame) {
    frames.forEach((f) => excludeIdSet.add(f.id));
  }

  const indexTextMap = getFrameIndexTextMap(getFrameTree(shapeComposite));
  const ext = withMeta ? "folly.svg" : "svg";
  const items: ZipItem[] = [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (!frameIdSet.has(frame.id)) continue;

    const info = getExportParamsForSelectedRange(shapeComposite, [frame.id], excludeIdSet, withMeta);
    const renderer = newShapeSVGRenderer({
      shapeComposite: info.targetShapeComposite,
      getDocumentMap: ctx.getDocumentMap,
      imageStore: ctx.getImageStore(),
      assetAPI: ctx.assetAPI,
      roundFloat: options.roundFloat,
    });
    const builder = newSVGImageBuilder({
      render: withMeta ? renderer.renderWithMeta : renderer.render,
      range: info.range,
    });

    const prefix = options.sequencePrefix ? `${indexTextMap.get(frame.id)}_` : "";
    const name = `${prefix}${escapeFilename(frame.name)}`;

    if (frameIdSet.size === 1) {
      return builder.toDataURL(async (url) => {
        saveFileInWeb(url, `${name}.${ext}`);
      });
    }

    const blob = await builder.toBlob();
    const buffer = await blob.arrayBuffer();
    items.push([name, ext, new Uint8Array(buffer)]);
    onProgress(items.length / frameIdSet.size);
  }

  await saveZipAsFile(withMeta ? "frames-folly-svg.zip" : "frames-svg.zip", items);
}

export async function printFrameAsDocument(
  ctx: AppCanvasStateContext,
  frameIdSet: Set<string>,
  onProgress: (progress: number) => void,
  options: Pick<ExportFrameOptions, "hideFrame" | "sequencePrefix" | "hideNameOnPrint">,
) {
  if (frameIdSet.size === 0) return;

  let subwindow: Window | null = null;
  try {
    subwindow = window.open(undefined, "_blank");
    if (!subwindow) return;

    onProgress(0);
    const shapeComposite = ctx.getShapeComposite();
    const frames = getAllFrameShapes(shapeComposite);

    const frameGroups = getAllFrameGroupShapes(shapeComposite);
    const excludeIdSet = new Set(frameGroups.map((f) => f.id));
    if (options.hideFrame) {
      frames.forEach((f) => excludeIdSet.add(f.id));
    }

    const indexTextMap = getFrameIndexTextMap(getFrameTree(shapeComposite));
    const items: [name: string, SVGElement][] = [];

    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (!frameIdSet.has(frame.id)) continue;

      const info = getExportParamsForSelectedRange(shapeComposite, [frame.id], excludeIdSet);
      const renderer = newShapeSVGRenderer({
        shapeComposite: info.targetShapeComposite,
        getDocumentMap: ctx.getDocumentMap,
        imageStore: ctx.getImageStore(),
        assetAPI: ctx.assetAPI,
      });
      const builder = newSVGImageBuilder({
        render: renderer.render,
        range: info.range,
      });
      const svg = await builder.getSvgElement();
      const prefix = options.sequencePrefix ? `${indexTextMap.get(frame.id)}_` : "";
      items.push([`${prefix}${frame.name}`, svg]);
      onProgress(items.length / frameIdSet.size);
    }

    const fragment = subwindow.document.createDocumentFragment();
    items.forEach(([name, svg]) => {
      fragment.appendChild(createFrameBlock(subwindow!, name, svg, options.hideNameOnPrint));
    });
    subwindow.document.body.appendChild(fragment);
    subwindow.document.title = "Frames";
    subwindow.print();
  } finally {
    subwindow?.close();
  }
}

function createFrameBlock(subwindow: Window, name: string, svg: SVGElement, hideName = false): HTMLElement {
  const div = subwindow.document.createElement("div");
  div.style.breakAfter = "page";

  if (!hideName) {
    const h2 = subwindow.document.createElement("h2");
    h2.textContent = name;
    h2.style.fontSize = "20px";
    h2.style.margin = "0 0 4px 0";
    h2.style.padding = "0";
    h2.style.fontFamily = "Arial";
    h2.style.fontWeight = "400";
    div.appendChild(h2);
  }

  div.appendChild(svg);
  return div;
}

function getFrameIndexTextMap(frameTree: TreeNode[]): Map<string, string> {
  const ret = new Map<string, string>();
  frameTree.forEach((tree, i) => {
    const rootText = `${i + 1}`;
    ret.set(tree.id, rootText);
    tree.children.forEach((c, j) => {
      ret.set(c.id, `${rootText}-${j + 1}`);
    });
  });
  return ret;
}

export async function saveSheetThumbnailAsSvg(
  sheetId: string,
  ctx: AppCanvasStateContext,
  onSaved?: (assetId: string, blob: Blob) => void,
) {
  const assetAPI = ctx.assetAPI;
  const imageStore = ctx.getImageStore();
  const shapeComposite = ctx.getShapeComposite();
  const range = shapeComposite.getWrapperRectForShapes(shapeComposite.shapes, true);
  const renderer = newShapeSVGRenderer({
    shapeComposite: shapeComposite,
    getDocumentMap: ctx.getDocumentMap,
    imageStore,
    assetAPI,
  });
  const builder = newSVGImageBuilder({
    render: renderer.renderWithMeta,
    range,
  });
  try {
    const blob = await builder.toBlob();
    const assetId = getSheetThumbnailFileName(sheetId);
    // Give up saving when the API is no longer ready
    // => This can happen when the workspace is disconnected
    await assetAPI.saveAsset(assetId, blob, true);
    onSaved?.(assetId, blob);
  } catch (e: any) {
    ctx.showToastMessage({
      text: `Failed to save sheet thumbnail. ${e.message}`,
      type: "error",
    });
    console.error(e);
  }
}

/**
 * All shapes in the sheet are the targets when "shapeIds" is undefined.
 */
export async function createSvgText(
  ctx: Pick<AppCanvasStateContext, "getShapeComposite" | "getDocumentMap" | "getImageStore" | "assetAPI">,
  shapeIds?: string[],
): Promise<string> {
  const shapeComposite = ctx.getShapeComposite();
  assertShapeExistence(shapeComposite, shapeIds);

  const targetIds = shapeIds ?? shapeComposite.mergedShapeTree.map((t) => t.id);
  const info = getExportParamsForSelectedShapes(shapeComposite, targetIds);
  if (info.targetShapeComposite.shapes.length === 0) throw new Error("There's no shape to export.");

  const renderer = newShapeSVGRenderer({
    shapeComposite: info.targetShapeComposite,
    getDocumentMap: ctx.getDocumentMap,
    imageStore: ctx.getImageStore(),
    assetAPI: ctx.assetAPI,
  });
  const blob = await newSVGImageBuilder({ render: renderer.render, range: info.range }).toBlob();
  return blob.text();
}

function assertShapeExistence(shapeComposite: ShapeComposite, shapeIds: string[] = []) {
  shapeIds.forEach((id) => {
    if (!Object.hasOwn(shapeComposite.shapeMap, id)) throw new Error(`Shape not found: ${id}`);
  });
}

const PREVIEW_PADDING = 20;
const PREVIEW_FRAME_NAME_SIZE = 18;
// Clients of MCP can refuse large results.
const PREVIEW_MAX_DATA_LENGTH = 700_000;
// PNG is suitable for diagrams, but gets too large when there are photos.
const PREVIEW_FORMATS: [type: string, quality?: number][] = [
  ["image/png"],
  ["image/jpeg", 0.8],
  ["image/jpeg", 0.5],
  ["image/jpeg", 0.2],
];

/**
 * Renders everything in the area as the user sees it, even when "shapeIds" is specified.
 */
export async function createSheetPreview(
  ctx: Pick<AppCanvasStateContext, "getShapeComposite" | "getDocumentMap" | "getImageStore">,
  target: { shapeIds?: string[]; area?: IRectangle },
  bgcolor?: Color,
): Promise<SheetPreview> {
  const shapeComposite = ctx.getShapeComposite();
  const range = getPreviewArea(shapeComposite, target);
  const { scale, ...size } = getPreviewImageSize(range);
  function getDataURL(imageStore: ImageStore): string {
    const renderer = newShapeRenderer({
      shapeComposite,
      getDocumentMap: ctx.getDocumentMap,
      imageStore,
      scale: 1 / scale,
      targetRect: range,
      noTextLod: true,
    });
    const canvas = createPreviewCanvas({
      render: (renderCtx) => {
        renderer.render(renderCtx);
        renderFrameNames(renderCtx, shapeComposite, PREVIEW_FRAME_NAME_SIZE, 1 / scale);
      },
      range,
      scale,
      size,
      backgroundColor: bgcolor ? rednerRGBA(bgcolor) : "#fff",
    });
    let url = "";
    for (const [type, quality] of PREVIEW_FORMATS) {
      url = canvas.toDataURL(type, quality);
      if (url.length <= PREVIEW_MAX_DATA_LENGTH) break;
    }
    return url;
  }

  const notes: string[] = [];
  const imageStore = ctx.getImageStore();
  const missingImages = shapeComposite.shapes
    .filter(isImageAssetShape)
    .filter((s) => s.assetId && !imageStore.getImage(s.assetId));
  if (shapeComposite.getShapesOverlappingRect(missingImages, range).length > 0) {
    notes.push("Some images aren't loaded. They're shown as gray boxes.");
  }

  let url: string;
  try {
    url = getDataURL(imageStore);
  } catch (e: any) {
    if (e?.name !== "SecurityError") throw e;
    // Browsers don't let canvases be read when they have particular SVG. e.g. "foreignObject"
    const imageDataList = imageStore.getImageDataList().filter(([, { type }]) => !type.startsWith("image/svg"));
    url = getDataURL(newImageStore({ imageDataList }));
    notes.push("SVG images can't be rendered here. They're shown as gray boxes.");
  }

  const [header, data] = url.split(",");
  return {
    data,
    mimeType: header.slice("data:".length, header.indexOf(";")),
    area: range,
    scale,
    size,
    note: notes.length > 0 ? notes.join(" ") : undefined,
  };
}

/**
 * The whole sheet is the target by default.
 */
export function getPreviewArea(
  shapeComposite: ShapeComposite,
  { shapeIds, area }: { shapeIds?: string[]; area?: IRectangle },
): IRectangle {
  assertShapeExistence(shapeComposite, shapeIds);
  if (shapeComposite.shapes.length === 0) throw new Error("The sheet is empty.");
  if (area) return area;

  const shapes = shapeIds ? shapeIds.map((id) => shapeComposite.shapeMap[id]) : shapeComposite.shapes;
  const rect = shapeComposite.getWrapperRectForShapes(shapes, true);
  // Keep the padding in the image as well, where names of frames are shown.
  const padding = PREVIEW_PADDING / Math.min(1, getPreviewImageSize(rect).scale);
  return getIntRectFromFloatRect(expandRect(rect, padding));
}
