// @vitest-environment node
import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { saveExportedSvg } from "./exportFile";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "folly-mcp-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

test("should save files without overwriting or leaving the directory", () => {
  const now = new Date("2026-01-02T03:04:05.678Z");
  const path0 = saveExportedSvg(dir, "../図 1", "<svg>0</svg>", now);
  const path1 = saveExportedSvg(dir, "../図 1", "<svg>1</svg>", now);
  expect(path0).toBe(join(dir, "_図_1-20260102030405.svg"));
  expect(path1).toBe(join(dir, "_図_1-20260102030405-1.svg"));
  expect(readFileSync(path0, "utf8")).toBe("<svg>0</svg>");
  expect(dirname(saveExportedSvg(dir, "", "", now))).toBe(dir);
});
