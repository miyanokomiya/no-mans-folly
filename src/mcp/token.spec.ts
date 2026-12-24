// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadOrCreateToken } from "./token";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "folly-token-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

describe("loadOrCreateToken", () => {
  test("should create the token readable only by the user and reuse it", () => {
    const path = join(dir, "sub", "token");
    const token = loadOrCreateToken(path);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(loadOrCreateToken(path)).toBe(token);
    expect(readdirSync(join(dir, "sub"))).toEqual(["token"]);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("should throw an error when the file is invalid", () => {
    const path = join(dir, "token");
    writeFileSync(path, "");
    expect(() => loadOrCreateToken(path)).toThrow("Invalid token file");
  });
});
