import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isValidLocalMcpToken } from "../composables/realtime/localMcp";

export const DEFAULT_TOKEN_PATH = join(homedir(), ".no-mans-folly-mcp", "token");

/**
 * The token is kept in the file so that the app doesn't have to be paired again whenever the server restarts.
 */
export function loadOrCreateToken(path: string): string {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!existsSync(path)) {
    const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      writeFileSync(tmpPath, randomBytes(24).toString("base64url"), { flag: "wx", mode: 0o600 });
      // This fails when the file exists, so servers starting simultaneously never overwrite each other's token.
      // The file always has the whole token since it appears after written.
      linkSync(tmpPath, path);
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }

  const token = readFileSync(path, "utf8").trim();
  if (!isValidLocalMcpToken(token)) {
    throw new Error(`Invalid token file. Delete it and restart the server: ${path}`);
  }
  return token;
}
