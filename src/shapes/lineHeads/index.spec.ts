import { describe, test, expect } from "vitest";
import {
  createLineHead,
  createLineHeadSVGClipPathCommand,
  createLineHeadSVGElementInfo,
  getLineHeadRotationOriginDistance,
  getLineHeadStruct,
  getLineHeadWrapperPath,
} from ".";
import { captureLineHead, TEST_LINE_WIDTH, TEST_TRANSFORM } from "./testUtils";

/**
 * Characterization tests for every line head type.
 * These snapshots pin the current output so that refactoring line heads doesn't change it unintentionally.
 */

const HEAD_TYPES = [
  "open",
  "closed_filled",
  "closed_blank",
  "dot_filled",
  "dot_blank",
  "dot_top_filled",
  "dot_top_blank",
  "diamond_filled",
  "diamond_blank",
  "star_stiff_filled",
  "star_stiff_blank",
  "stealth_filled",
  "square_filled",
  "square_blank",
  "bar",
  "cross",
  "diamond_stiff_filled",
  "diamond_stiff_blank",
  "square_stiff_filled",
  "square_stiff_blank",
  "cross_stiff",
  "stealth_blank",
  "bullseye",
  "slash",
  "circle_plus",
  "circle_plus_stiff",
  "heart_filled",
  "spade_filled",
  "clover_filled",
  "heart_blank",
  "spade_blank",
  "clover_blank",
  "circle_minus_stiff",
  "er_one",
  "er_many",
  "er_one_only",
  "er_one_many",
  "er_zero_one",
  "er_zero_many",
];

const LINE_WIDTH = TEST_LINE_WIDTH;
const TRANSFORM = TEST_TRANSFORM;

describe("line heads", () => {
  test.each(HEAD_TYPES)("should keep the behavior of %s", (type) => {
    const struct = getLineHeadStruct(type);
    expect(struct.label).not.toBe("Unknown");

    const results = [undefined, 3].map((size) => {
      const head = createLineHead(type, { size });
      return { size, ...captureLineHead(struct, head) };
    });

    expect({
      label: struct.label,
      createdType: createLineHead(type).type,
      results,
    }).toMatchSnapshot();
  });

  test("should clip the line in front of the open arrow wings when its stroke is thinner", () => {
    const struct = getLineHeadStruct("open");
    expect(captureLineHead(struct, createLineHead("open")).clip).toEqual([]);
    expect(captureLineHead(struct, createLineHead("open", { strokeRatio: 1 })).clip).toEqual([]);
    expect(captureLineHead(struct, createLineHead("open", { strokeRatio: 0.5 }))).toMatchSnapshot();
  });

  test("should fall back to the empty head for unknown types", () => {
    const head = createLineHead("unknown_type");
    expect(head.type).toBe("unknown");
    expect(getLineHeadWrapperPath(head, TRANSFORM, LINE_WIDTH)).toEqual([]);
    expect(createLineHeadSVGElementInfo(head, TRANSFORM, LINE_WIDTH)).toBe(undefined);
    expect(createLineHeadSVGClipPathCommand(head, TRANSFORM, LINE_WIDTH)).toBe(undefined);
    expect(getLineHeadRotationOriginDistance(head, LINE_WIDTH)).toBe(undefined);
  });
});
