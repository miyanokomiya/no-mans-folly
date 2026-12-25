import { describe, expect, test } from "vitest";
import { getAssetSearchText } from "./assetSearch";

describe("getAssetSearchText", () => {
  test("should contain all words", () => {
    expect(getAssetSearchText("dir a")).toBe("dir a");
    expect(getAssetSearchText("dir a", {})).toBe("dir a");
    expect(getAssetSearchText("dir a", { tags: ["b", "c d"] })).toBe("dir a b c d");
    expect(getAssetSearchText("dir a", { tags: ["b"], aka: ["X"] })).toBe("dir a x b");
  });
});
