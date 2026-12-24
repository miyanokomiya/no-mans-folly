import type { Shape, Size } from "../models";
import type { DocAttributes, DocDelta, DocOutput } from "../models/document";
import { canHaveText, getCommonStruct, resizeOnTextEdit, shouldResizeOnTextEdit } from "../shapes";
import { isTextShape } from "../shapes/text";
import { hexToColor, rednerRGBA } from "../utils/color";
import { getInitialOutput } from "../utils/texts/textEditor";

/**
 * Returns the size of the text wrapped at "maxWidth".
 */
export type MeasureText = (doc: DocOutput, maxWidth: number) => Promise<Size>;

export type TextStyleInput = {
  fontSize?: number;
  bold?: boolean;
  textColor?: string;
  textAlign?: "left" | "center" | "right";
  textVerticalAlign?: "top" | "middle" | "bottom";
};

/**
 * Returns undefined when the input has nothing to do with the text.
 */
export function getTextPatch(
  shape: Shape,
  doc: DocOutput = [],
  input: TextStyleInput & { text?: string },
): DocDelta | undefined {
  const inline = getInlineAttributes(input);
  const block = getBlockAttributes(input);
  if (input.text === undefined && Object.keys({ ...inline, ...block }).length === 0) return;
  if (!canHaveText(getCommonStruct, shape)) throw new Error(`This shape can't have text: ${shape.id}`);

  if (input.text === undefined && doc.length > 0) {
    return doc.flatMap((d) =>
      d.insert
        .split(/(\n)/)
        .filter((s) => s)
        .map((s) => ({ retain: s.length, attributes: s === "\n" ? { ...inline, ...block } : inline })),
    );
  }

  const text = input.text ?? "";
  if (isTextShape(shape)) assertTextShapeContent(text, shape.id);
  // Inherit the style of the beginning of current text.
  const inserts = createDoc(
    text,
    { ...findTextAttributes(doc), ...inline },
    { ...doc.at(-1)?.attributes, ...inline, ...block },
  );
  const length = doc.reduce((n, d) => n + d.insert.length, 0);
  return length > 0 ? [...inserts, { delete: length }] : inserts;
}

/**
 * Some shapes such as text shapes derive their sizes from their text.
 */
export async function getPatchToFitText(
  shape: Shape,
  doc: DocOutput,
  measureText: MeasureText,
): Promise<Partial<Shape> | undefined> {
  const info = shouldResizeOnTextEdit(getCommonStruct, shape);
  if (!info?.maxWidth) return;
  return resizeOnTextEdit(getCommonStruct, shape, await measureText(doc, info.maxWidth));
}

export function assertTextShapeContent(text: string, key: string) {
  // The app deletes text shapes when their text gets empty.
  if (!text.trim()) throw new Error(`Text shapes can't be empty: ${key}`);
}

export function getInlineAttributes({ fontSize, bold, textColor }: TextStyleInput): DocAttributes {
  const ret: DocAttributes = {};
  if (fontSize !== undefined) ret.size = fontSize;
  // Attributes are removed by "null".
  if (bold !== undefined) ret.bold = bold || null;
  if (textColor) ret.color = rednerRGBA(hexToColor(textColor));
  return ret;
}

export function getBlockAttributes({ textAlign, textVerticalAlign }: TextStyleInput): DocAttributes {
  return {
    ...(textAlign ? { align: textAlign } : {}),
    ...(textVerticalAlign ? { direction: textVerticalAlign } : {}),
  };
}

export function createDoc(text: string, inline: DocAttributes, linebreak: DocAttributes): DocOutput {
  const linebreaks = getInitialOutput(linebreak);
  const attributes = Object.keys(inline).length > 0 ? inline : undefined;
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap((line) => (line ? [{ insert: line, attributes }, ...linebreaks] : linebreaks));
}

export function findTextAttributes(doc?: DocOutput): DocAttributes | undefined {
  return doc?.find((d) => d.insert.trim())?.attributes;
}

export function getPlainText(doc?: DocOutput): string {
  return (doc ?? [])
    .map((d) => d.insert)
    .join("")
    .trim();
}
