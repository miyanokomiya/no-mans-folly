import { type AffineMatrix, getCenter, getDistance, MINVALUE, multiAffines } from "okageo";
import type { Shape, Size } from "../models";
import type { DocOutput } from "../models/document";
import type { ShapeComposite } from "../composables/shapeComposite";
import {
  getCommonStruct,
  getLocalRectPolygon,
  getTextRangeRect,
  getWrapperRect,
  resizeShape,
  shouldResizeOnTextEdit,
} from "../shapes";
import { applyRangeWidthToLineWord, splitOutputsIntoLineWord } from "../utils/texts/textEditor";
import type { WordItem } from "../utils/texts/textEditorCore";
import { getPlainText, type MeasureText } from "./text";

export type TextProblem = "broken_word" | "overflow";

export type TextIssue = {
  problems: TextProblem[];
  /** Bounds holding the text. The center is the same as the current one. */
  suggestedBounds?: { x: number; y: number; width: number; height: number };
};

/** Differences less than this are invisible. */
const OVERFLOW_TOLERANCE = 1;
/** Scripts without spaces can be wrapped anywhere, but too short lines are hard to read. */
const MIN_LETTERS_IN_LINE = 5;
const UNLIMITED_WIDTH = 1e6;
const MAX_SIZE = 1e5;

/**
 * Returns true when the shape has its own size regardless of its text.
 * Text shapes, tree nodes and so on always fit their text, and cells depend on their table.
 */
export function hasFixedTextArea(shapeComposite: ShapeComposite, shape: Shape): boolean {
  if (!getTextRangeRect(getCommonStruct, shape) || shouldResizeOnTextEdit(getCommonStruct, shape)) return false;
  return !(shapeComposite.isInTableCell(shape) && (shape.lcH || shape.lcV));
}

export async function getTextIssue(
  shape: Shape,
  doc: DocOutput | undefined,
  measureText: MeasureText,
): Promise<TextIssue | undefined> {
  if (!doc || !getPlainText(doc)) return;

  const { problems } = await checkText(shape, doc, measureText);
  if (problems.length === 0) return;
  // Bounds of rotated shapes can't represent their sizes.
  if (shape.rotation) return { problems };

  const size = await getSizeToFitText(shape, doc, measureText);
  return {
    problems,
    suggestedBounds: size && getWrapperRect(getCommonStruct, resizeFromCenter(shape, size)),
  };
}

/**
 * Returns the smallest size to hold the text. It's never smaller than the current one.
 * The width grows only when some words are broken or lines are too short to read, and then the height grows.
 * Returns undefined when the current size is enough or no size can hold the text.
 */
export async function getSizeToFitText(
  shape: Shape,
  doc: DocOutput | undefined,
  measureText: MeasureText,
  resize: (size: Size) => Shape = (size) => resizeFromCenter(shape, size),
): Promise<Size | undefined> {
  if (!doc || !getPlainText(doc)) return;

  const { problems, range } = await checkText(shape, doc, measureText);
  if (problems.length === 0) return;

  const minWidthDoc = getMinWidthDoc(doc, problems.includes("broken_word"));
  const minWidth = minWidthDoc.length > 0 ? (await measureText(minWidthDoc, UNLIMITED_WIDTH)).width : 0;
  const textWidth = Math.max(minWidth, range.width);
  const src = getLocalSize(shape);
  let size = src;
  const getRange = (s: Size) => getTextRangeRect(getCommonStruct, resize(s))!;

  // Either side can affect the other depending on the shape. e.g. round ends of a capsule
  for (let i = 0; i < 10; i++) {
    const { width } = getRange(size);
    if (width < textWidth - MINVALUE) {
      const next = findSize(size.width, (v) => getRange({ ...size, width: v }).width >= textWidth - MINVALUE);
      if (next === undefined) return;
      size = { ...size, width: next };
      continue;
    }

    const { height } = await measureText(doc, width);
    if (getRange(size).height >= height - MINVALUE) return size;
    const next = findSize(size.height, (v) => getRange({ ...size, height: v }).height >= height - MINVALUE);
    if (next === undefined) return;
    size = { ...size, height: next };
  }
}

export function getAffineToResizeFromCenter(shape: Shape, size: Size): AffineMatrix {
  const polygon = getLocalRectPolygon(getCommonStruct, shape);
  const c = getCenter(polygon[0], polygon[2]);
  const src = getLocalSize(shape);
  const [sin, cos] = [Math.sin(shape.rotation), Math.cos(shape.rotation)];
  return multiAffines([
    [1, 0, 0, 1, c.x, c.y],
    [cos, sin, -sin, cos, 0, 0],
    [size.width / src.width, 0, 0, size.height / src.height, 0, 0],
    [cos, -sin, sin, cos, 0, 0],
    [1, 0, 0, 1, -c.x, -c.y],
  ]);
}

function resizeFromCenter(shape: Shape, size: Size): Shape {
  return { ...shape, ...resizeShape(getCommonStruct, shape, getAffineToResizeFromCenter(shape, size)) };
}

function getLocalSize(shape: Shape): Size {
  const [tl, tr, br] = getLocalRectPolygon(getCommonStruct, shape);
  return { width: getDistance(tl, tr), height: getDistance(tr, br) };
}

async function checkText(shape: Shape, doc: DocOutput, measureText: MeasureText) {
  const range = getTextRangeRect(getCommonStruct, shape)!;
  const rangeWidth = Math.max(1, range.width);
  const wordsDoc = getWordsDoc(doc);
  const [size, wordsSize] = await Promise.all([measureText(doc, rangeWidth), measureText(wordsDoc, UNLIMITED_WIDTH)]);

  const problems: TextProblem[] = [];
  // Measured widths are rounded up, so that they aren't enough to detect broken words.
  if (range.width < wordsSize.width && (await measureText(wordsDoc, rangeWidth)).height > wordsSize.height) {
    problems.push("broken_word");
  }
  if (size.height > range.height + OVERFLOW_TOLERANCE) problems.push("overflow");
  return { problems, range };
}

/**
 * Returns the doc having each word in its own line.
 * Its width is the one of the longest word, and it gets taller when some words are broken.
 * Each letter in scripts without spaces is regarded as a word in the same manner as the line wrapping.
 */
function getWordsDoc(doc: DocOutput): DocOutput {
  return mapToLines(doc, (words) => words);
}

/**
 * Returns the doc having each part that should be in a single line.
 */
function getMinWidthDoc(doc: DocOutput, withWords: boolean): DocOutput {
  return mapToLines(doc, (words) =>
    words.flatMap((word, i) => {
      if (isWrappableLetter(word)) {
        const parts = words.slice(i, i + MIN_LETTERS_IN_LINE);
        const end = parts.findIndex((w) => !isWrappableLetter(w));
        return [parts.slice(0, end === -1 ? undefined : end).flat()];
      }
      if (!withWords) return [];
      // The space before the word can be wrapped together. It would occupy a line when there was no room for it.
      const head = words[i - 1]?.[0][0] === " " ? words[i - 1] : [];
      // Punctuation marks would be left alone in the next line as well.
      const tail = words[i + 1]?.length === 1 && /[.,:;!?)]/.test(words[i + 1][0][0]) ? words[i + 1] : [];
      return [[...head, ...word, ...tail]];
    }),
  );
}

function isWrappableLetter(word: WordItem): boolean {
  return word.length === 1 && (word[0][0].codePointAt(0) ?? 0) > 255;
}

function mapToLines(doc: DocOutput, getParts: (words: WordItem[]) => WordItem[]): DocOutput {
  const lines = new Map<string, DocOutput>();
  const lineWord = splitOutputsIntoLineWord(doc);
  const blocks = applyRangeWidthToLineWord(lineWord, UNLIMITED_WIDTH);
  lineWord.forEach((words, i) => {
    const linebreak = words.at(-1)![0];
    const padding = blocks[i][0][0][1]?.padding;
    getParts(words.slice(0, -1)).forEach((part) => {
      const line: DocOutput = [
        ...part.map(([insert, , attributes]) => ({ insert, attributes })),
        ...(padding ? getLinebreaksWithPadding(padding) : [{ insert: "\n", attributes: linebreak[2] }]),
      ];
      lines.set(JSON.stringify(line), line);
    });
  });
  return [...lines.values()].flat();
}

/**
 * The space for markers depends on the position in the list. e.g. "10." is wider than "9."
 * This keeps the space of the original item by a bullet at the beginning of a list, whose space is twice its font size.
 */
function getLinebreaksWithPadding(padding: number): DocOutput {
  return [{ insert: "\n", attributes: { list: "bullet", size: padding / 2 } }, { insert: "\n" }];
}

/**
 * Returns the smallest size satisfying the condition.
 * The size grows by even numbers, so that the position remains on the same grid when both sides grow.
 */
function findSize(src: number, isEnough: (size: number) => boolean): number | undefined {
  let max = 1;
  while (!isEnough(src + max * 2)) {
    max *= 2;
    if (src + max * 2 > MAX_SIZE) return;
  }
  let min = Math.floor(max / 2);
  while (max - min > 1) {
    const middle = Math.floor((min + max) / 2);
    if (isEnough(src + middle * 2)) max = middle;
    else min = middle;
  }
  return src + max * 2;
}
