import type { Shape, Size } from "../models";
import type { DocAttributes, DocAttributesBlock, DocDelta, DocOutput } from "../models/document";
import { canHaveText, getCommonStruct, resizeOnTextEdit, shouldResizeOnTextEdit } from "../shapes";
import { isTextShape } from "../shapes/text";
import { colorToHex, hexToColor, parseRGBA, rednerRGBA } from "../utils/color";
import { getInitialOutput } from "../utils/texts/textEditor";

export const LIST_TYPES = ["bullet", "ordered", "continued", "none"] as const;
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

/** "list" makes each line an item. "continued" is for lines without markers in the item above. */
export type TextPartStyleInput = InlineStyleInput & { list?: (typeof LIST_TYPES)[number] };

export type TextStyleInput = TextPartStyleInput & {
  textAlign?: "left" | "center" | "right";
  textVerticalAlign?: "top" | "middle" | "bottom";
};

export type TextPart = TextPartStyleInput & { text: string };
/**
 * Parts are joined without any separator, and can have their own styles.
 * The first part in each line determines whether the line is an item of a list.
 */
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
    return splitIntoLines(doc).flatMap(({ outputs, linebreak }) => [
      ...outputs.map((d) => ({ retain: d.insert.length, attributes: inline })),
      ...(linebreak ? [{ retain: 1, attributes: { ...inline, ...getLineAttributes(block, outputs.length > 0) } }] : []),
    ]);
  }

  const text = input.text ?? "";
  if (isTextShape(shape)) assertTextShapeContent(text, shape.id);
  // Inherit the style of the beginning of current text.
  // When parts are specified, only styles in common are inherited because others belong to parts of current text.
  const base = typeof text === "string" ? findTextAttributes(doc) : getCommonTextAttributes(doc);
  const inserts = createDoc(text, { ...base, ...inline }, { ...getCommonBlockAttributes(doc), ...block });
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

export function getBlockAttributes({ textAlign, textVerticalAlign, list }: TextStyleInput): DocAttributes {
  return {
    ...(textAlign ? { align: textAlign } : {}),
    ...(textVerticalAlign ? { direction: textVerticalAlign } : {}),
    ...getListAttributes(list),
  };
}

function getListAttributes(list: TextPartStyleInput["list"]): DocAttributesBlock {
  if (!list) return {};
  if (list === "none") return { list: null, indent: null };
  return { list: list === "continued" ? "empty" : list };
}

function isMarkerList(list: DocAttributes["list"]): list is "bullet" | "ordered" {
  return list === "bullet" || list === "ordered";
}

/**
 * Blank lines in a list have no marker, but don't interrupt the numbering.
 */
function getLineAttributes(block: DocAttributes, hasText: boolean): DocAttributes {
  return isMarkerList(block.list) && !hasText ? { ...block, list: "empty" } : block;
}

type DocLine = { outputs: DocOutput; linebreak?: DocAttributes };

function splitIntoLines(doc: DocOutput): DocLine[] {
  const ret: DocLine[] = [];
  let outputs: DocOutput = [];
  doc.forEach(({ insert, attributes }) => {
    insert.split(/(\n)/).forEach((text) => {
      if (text === "\n") {
        ret.push({ outputs, linebreak: attributes ?? {} });
        outputs = [];
      } else if (text) {
        outputs.push({ insert: text, attributes });
      }
    });
  });
  if (outputs.length > 0) ret.push({ outputs });
  return ret;
}

/**
 * Only some lines can be items of a list, whereas other attributes are usually shared by all lines.
 */
function getCommonBlockAttributes(doc: DocOutput): DocAttributes {
  const { align, lineheight, direction } = doc.at(-1)?.attributes ?? {};
  const lines = splitIntoLines(doc)
    .filter((l) => l.outputs.length > 0)
    .map((l) => l.linebreak ?? {});
  // Lines without markers belong to the items above them.
  const listLines = lines.filter((l) => l.list !== "empty");
  const { list, indent } = getCommonAttributes(listLines.length > 0 ? listLines : lines);
  return Object.fromEntries(
    Object.entries({ align, lineheight, direction, list, indent: list ? indent : undefined }).filter(
      ([, v]) => v !== undefined && v !== null,
    ),
  );
}

/**
 * "inline" and "block" are the base style of parts.
 */
export function createDoc(text: TextInput, inline: DocAttributes, block: DocAttributes): DocOutput {
  const parts = typeof text === "string" ? [text] : text;
  const ret: DocOutput = [];
  let baseStyle = { inline, block };
  // Linebreaks have the same style as the text before them, so that they don't affect the height of the line.
  let lineStyle: typeof baseStyle | undefined;

  function breakLine() {
    const style = lineStyle ?? baseStyle;
    // Links are only for texts.
    const inline = style.inline.link ? { ...style.inline, link: null } : style.inline;
    ret.push(...getInitialOutput({ ...inline, ...getLineAttributes(style.block, !!lineStyle) }));
    lineStyle = undefined;
  }

  parts.forEach((part) => {
    const { text: src, ...input } = typeof part === "string" ? { text: part } : part;
    if (!src) return;

    baseStyle = {
      inline: { ...inline, ...getInlineAttributes(input) },
      block: { ...block, ...getListAttributes(input.list) },
    };
    const attributes = Object.keys(baseStyle.inline).length > 0 ? baseStyle.inline : undefined;
    src
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .forEach((line, i) => {
        if (i > 0) breakLine();
        if (!line) return;
        ret.push({ insert: line, attributes });
        lineStyle = { inline: baseStyle.inline, block: lineStyle?.block ?? baseStyle.block };
      });
  });
  breakLine();
  return ret;
}

export function findTextAttributes(doc?: DocOutput): DocAttributes | undefined {
  return doc?.find((d) => d.insert.trim())?.attributes;
}

export function getCommonTextAttributes(doc: DocOutput = []): DocAttributes {
  return getCommonAttributes(doc.filter((d) => d.insert.trim()).map((d) => d.attributes ?? {}));
}

function getCommonAttributes([first = {}, ...others]: DocAttributes[]): DocAttributes {
  return Object.fromEntries(
    Object.entries(first).filter(([key, v]) => others.every((attrs) => attrs[key as keyof DocAttributes] === v)),
  );
}

/**
 * Returns the style of the text, or its parts when they have different styles.
 */
export function summarizeTextStyle(doc: DocOutput = []): TextPartStyleInput | { textParts: TextPart[] } {
  const parts: { text: string; style: TextPartStyleInput }[] = [];
  function addPart(text: string, style: TextPartStyleInput) {
    const last = parts.at(-1);
    if (last && isSameStyle(last.style, style)) last.text += text;
    else parts.push({ text, style });
  }

  const lines = splitIntoLines(doc);
  // Lines out of lists have to be explicit. Otherwise, they could inherit the list when the parts are used as the input.
  const noList = lines.some((l) => isMarkerList(l.linebreak?.list)) ? ({ list: "none" } as const) : {};
  let listStyle: Pick<TextPartStyleInput, "list"> = noList;
  lines.forEach(({ outputs, linebreak }) => {
    const list = linebreak?.list;
    if (isMarkerList(list)) listStyle = { list };
    else if (list !== "empty") listStyle = noList;
    else if (outputs.length > 0) listStyle = { list: "continued" };
    // Other blank lines without markers belong to the list before them.
    const getStyle = (attributes?: DocAttributes) => ({ ...getInlineStyle(attributes), ...listStyle });
    outputs.forEach((d) => addPart(d.insert, getStyle(d.attributes)));
    // Inline styles of linebreaks are invisible.
    if (linebreak) addPart("\n", getStyle(outputs.length > 0 ? outputs.at(-1)!.attributes : linebreak));
  });

  const first = parts.find((p) => p.text.trim())?.style;
  if (!first) return {};
  // Blank lines out of lists restart the numbering.
  if (parts.every(({ text, style }) => (text.trim() ? isSameStyle(style, first) : style.list === first.list)))
    return first;
  // The last linebreak isn't a part of the content.
  const last = parts.at(-1)!;
  last.text = last.text.replace(/\n$/, "");
  return { textParts: parts.filter((p) => p.text).map(({ text, style }) => ({ text, ...style })) };
}

function isSameStyle(a: TextPartStyleInput, b: TextPartStyleInput): boolean {
  return (["fontSize", "textColor", "list", ...FLAG_STYLES] as const).every((key) => a[key] === b[key]);
}

export function getPlainText(doc?: DocOutput): string {
  return (doc ?? [])
    .map((d) => d.insert)
    .join("")
    .trim();
}
