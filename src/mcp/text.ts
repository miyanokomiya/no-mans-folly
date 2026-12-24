import type { Shape, Size } from "../models";
import type { DocAttributes, DocDelta, DocOutput } from "../models/document";
import { canHaveText, getCommonStruct, resizeOnTextEdit, shouldResizeOnTextEdit } from "../shapes";
import { isTextShape } from "../shapes/text";
import { colorToHex, hexToColor, parseRGBA, rednerRGBA } from "../utils/color";
import { getInitialOutput } from "../utils/texts/textEditor";

const FLAG_STYLES = ["bold", "italic", "underline", "strike"] as const;

/**
 * Returns the size of the text wrapped at "maxWidth".
 */
export type MeasureText = (doc: DocOutput, maxWidth: number) => Promise<Size>;

export type InlineStyleInput = {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  textColor?: string;
};

export type TextStyleInput = InlineStyleInput & {
  textAlign?: "left" | "center" | "right";
  textVerticalAlign?: "top" | "middle" | "bottom";
};

export type TextPart = InlineStyleInput & { text: string };
/** Parts are joined without any separator, and can have their own styles. */
export type TextInput = string | (string | TextPart)[];

/**
 * Returns undefined when the input has nothing to do with the text.
 */
export function getTextPatch(
  shape: Shape,
  doc: DocOutput = [],
  input: TextStyleInput & { text?: TextInput },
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
  // When parts are specified, only styles in common are inherited because others belong to parts of current text.
  const base = typeof text === "string" ? findTextAttributes(doc) : getCommonTextAttributes(doc);
  const inserts = createDoc(text, { ...base, ...inline }, { ...pickBlockAttributes(doc.at(-1)?.attributes), ...block });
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

export function assertTextShapeContent(text: TextInput, key: string) {
  // The app deletes text shapes when their text gets empty.
  if (!joinTextInput(text).trim()) throw new Error(`Text shapes can't be empty: ${key}`);
}

export function joinTextInput(text: TextInput = ""): string {
  return typeof text === "string" ? text : text.map((part) => (typeof part === "string" ? part : part.text)).join("");
}

export function getInlineAttributes(input: InlineStyleInput): DocAttributes {
  const ret: DocAttributes = {};
  if (input.fontSize !== undefined) ret.size = input.fontSize;
  FLAG_STYLES.forEach((key) => {
    // Attributes are removed by "null".
    if (input[key] !== undefined) ret[key] = input[key] || null;
  });
  if (input.textColor) ret.color = rednerRGBA(hexToColor(input.textColor));
  return ret;
}

function getInlineStyle(attributes: DocAttributes = {}): InlineStyleInput {
  const ret: InlineStyleInput = {};
  if (attributes.size) ret.fontSize = attributes.size;
  FLAG_STYLES.forEach((key) => {
    if (attributes[key]) ret[key] = true;
  });
  const color = attributes.color && parseRGBA(attributes.color);
  if (color) ret.textColor = colorToHex(color);
  return ret;
}

export function getBlockAttributes({ textAlign, textVerticalAlign }: TextStyleInput): DocAttributes {
  return {
    ...(textAlign ? { align: textAlign } : {}),
    ...(textVerticalAlign ? { direction: textVerticalAlign } : {}),
  };
}

function pickBlockAttributes({ align, lineheight, list, indent, direction }: DocAttributes = {}): DocAttributes {
  return Object.fromEntries(
    Object.entries({ align, lineheight, list, indent, direction }).filter(([, v]) => v !== undefined && v !== null),
  );
}

/**
 * "inline" is the base style of parts.
 */
export function createDoc(text: TextInput, inline: DocAttributes, block: DocAttributes): DocOutput {
  const parts = typeof text === "string" ? [text] : text;
  const ret: DocOutput = [];
  // Linebreaks have the same style as the text before them, so that they don't affect the height of the line.
  let lineStyle: DocAttributes | undefined;
  let lastStyle = inline;
  parts.forEach((part) => {
    const [insert, style] =
      typeof part === "string" ? [part, inline] : [part.text, { ...inline, ...getInlineAttributes(part) }];
    if (!insert) return;

    const attributes = Object.keys(style).length > 0 ? style : undefined;
    insert
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .forEach((line, i) => {
        if (i > 0) {
          ret.push(...getInitialOutput({ ...(lineStyle ?? style), ...block }));
          lineStyle = undefined;
        }
        if (line) {
          ret.push({ insert: line, attributes });
          lineStyle = style;
        }
      });
    lastStyle = style;
  });
  return [...ret, ...getInitialOutput({ ...(lineStyle ?? lastStyle), ...block })];
}

export function findTextAttributes(doc?: DocOutput): DocAttributes | undefined {
  return doc?.find((d) => d.insert.trim())?.attributes;
}

function getCommonTextAttributes(doc?: DocOutput): DocAttributes {
  const list = (doc ?? []).filter((d) => d.insert.trim()).map((d) => d.attributes ?? {});
  if (list.length === 0) return {};
  return Object.fromEntries(
    Object.entries(list[0]).filter(([key, v]) => list.every((attrs) => attrs[key as keyof DocAttributes] === v)),
  );
}

/**
 * Returns the style of the text, or its parts when they have different styles.
 */
export function summarizeTextStyle(doc: DocOutput = []): InlineStyleInput | { textParts: TextPart[] } {
  const parts: { text: string; style: InlineStyleInput }[] = [];
  let lineStyle: InlineStyleInput | undefined;
  doc.forEach(({ insert, attributes }) => {
    insert.split(/(\n)/).forEach((text) => {
      if (!text) return;
      const isLinebreak = text === "\n";
      // Styles of linebreaks are invisible.
      const style = (isLinebreak && lineStyle) || getInlineStyle(attributes);
      lineStyle = isLinebreak ? undefined : style;
      const last = parts.at(-1);
      if (last && isSameStyle(last.style, style)) last.text += text;
      else parts.push({ text, style });
    });
  });

  const [first, ...others] = parts.filter((p) => p.text.trim()).map((p) => p.style);
  if (!first) return {};
  if (others.every((style) => isSameStyle(style, first))) return first;
  // The last linebreak isn't a part of the content.
  const last = parts.at(-1)!;
  last.text = last.text.replace(/\n$/, "");
  return { textParts: parts.filter((p) => p.text).map(({ text, style }) => ({ text, ...style })) };
}

function isSameStyle(a: InlineStyleInput, b: InlineStyleInput): boolean {
  return a.fontSize === b.fontSize && a.textColor === b.textColor && FLAG_STYLES.every((key) => a[key] === b[key]);
}

export function getPlainText(doc?: DocOutput): string {
  return (doc ?? [])
    .map((d) => d.insert)
    .join("")
    .trim();
}
