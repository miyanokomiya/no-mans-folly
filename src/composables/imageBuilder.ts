import { IRectangle } from "okageo";
import { Size } from "../models";
import { CanvasCTX } from "../utils/types";

// Browsers usually have specific canvas size limitation.
// Ref: https://developer.mozilla.org/en-US/docs/Web/HTML/Element/canvas#maximum_canvas_size
const MAX_SIZE = 10000;

export function avoidEmptyRange(range: IRectangle): IRectangle {
  const isEmpty = range.width <= 0 || range.height <= 0;
  const x = isEmpty ? 0 : range.x;
  const y = isEmpty ? 0 : range.y;
  const width = isEmpty ? 10 : range.width;
  const height = isEmpty ? 10 : range.height;
  return { x, y, width, height };
}

interface Option {
  render: (renderCtx: CanvasCTX) => void;
  range: IRectangle;
}

export function newImageBuilder({ render, range }: Option) {
  const { x, y, width, height } = avoidEmptyRange(range);
  const canvas = createCanvas();
  const rate = Math.min(1, MAX_SIZE / Math.max(width, height));
  canvas.width = Math.ceil(width * rate);
  canvas.height = Math.ceil(height * rate);
  const renderCtx = canvas.getContext("2d")!;
  renderCtx.scale(rate, rate);
  renderCtx.translate(-Math.floor(x), -Math.floor(y));
  render(renderCtx);

  async function toBlob(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error("Failed to create blob."));
          return;
        }

        resolve(blob);
      }, "image/png");
    });
  }

  function toDataURL(): string {
    return canvas.toDataURL("image/png");
  }

  return { toBlob, toDataURL };
}
export type ImageBuilder = ReturnType<typeof newImageBuilder>;

// AI models shrink images exceeding these limits. Then, positions in the image no longer match the scale.
const PREVIEW_MAX_SIZE = 1568;
const PREVIEW_MAX_AREA = 1568 * 28 * 28;
const PREVIEW_MAX_SCALE = 2;

export function getPreviewImageSize({ width, height }: Size): Size & { scale: number } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const scale = Math.min(PREVIEW_MAX_SCALE, PREVIEW_MAX_SIZE / Math.max(w, h), Math.sqrt(PREVIEW_MAX_AREA / (w * h)));
  return { scale, width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)) };
}

interface PreviewOption extends Option {
  scale: number;
  size: Size;
  backgroundColor: string;
}

/**
 * Unlike exported images, the size and the scale are configurable, and the background is always filled.
 */
export function createPreviewCanvas({ render, range, scale, size, backgroundColor }: PreviewOption): HTMLCanvasElement {
  const canvas = createCanvas();
  canvas.width = size.width;
  canvas.height = size.height;
  const renderCtx = canvas.getContext("2d")!;
  // The background can be translucent.
  ["#fff", backgroundColor].forEach((color) => {
    renderCtx.fillStyle = color;
    renderCtx.fillRect(0, 0, size.width, size.height);
  });
  renderCtx.scale(scale, scale);
  renderCtx.translate(-range.x, -range.y);
  render(renderCtx);
  return canvas;
}

function createCanvas(): HTMLCanvasElement {
  return document.createElement("canvas");
}

interface SVGOption {
  render: (renderCtx: CanvasCTX) => Promise<SVGSVGElement>;
  range: IRectangle;
}

export function newSVGImageBuilder({ render, range }: SVGOption) {
  const { x, y, width, height } = avoidEmptyRange(range);
  const canvas = createCanvas();
  const rate = Math.min(1, MAX_SIZE / Math.max(width, height));
  canvas.width = Math.ceil(width * rate);
  canvas.height = Math.ceil(height * rate);
  const renderCtx = canvas.getContext("2d")!;

  let elm: SVGSVGElement;
  async function procRender() {
    elm = await render(renderCtx);
    elm.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
    elm.setAttribute("width", `${width}`);
    elm.setAttribute("height", `${height}`);
  }

  async function toBlob() {
    if (!elm) {
      await procRender();
    }
    const svg = new XMLSerializer().serializeToString(elm);
    return new Blob([`${XML_PROLONG}\n${svg}`], { type: "image/svg+xml" });
  }

  /**
   * The url will be revoked right after "fn" finishes.
   */
  async function toDataURL(fn: (url: string) => Promise<void> | void) {
    const blob = await toBlob();
    const url = URL.createObjectURL(blob);
    await fn(url);
    URL.revokeObjectURL(url);
  }

  async function getSvgElement() {
    if (!elm) {
      await procRender();
    }
    return elm;
  }

  return { toBlob, toDataURL, getSvgElement };
}
export type SVGImageBuilder = ReturnType<typeof newSVGImageBuilder>;

const XML_PROLONG = '<?xml version = "1.0" standalone = "no"?>';
