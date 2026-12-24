import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isValidLocalMcpToken } from "../composables/realtime/localMcp";

export const DEFAULT_TOKEN_PATH = join(homedir(), ".no-mans-folly-mcp", "token");

/**
 * The token is kept in the file so that the app doesn't have to be paired again whenever the server restarts.
 */
export function loadOrCreateToken(path: string): string {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    // "wx" fails when the file exists, so servers starting simultaneously never overwrite each other's token.
    writeFileSync(path, randomBytes(24).toString("base64url"), { flag: "wx", mode: 0o600 });
  } catch (e: any) {
    if (e?.code !== "EEXIST") throw e;
  }

  const token = readFileSync(path, "utf8").trim();
  if (!isValidLocalMcpToken(token)) {
    throw new Error(`Invalid token file. Delete it and restart the server: ${path}`);
  }
  return token;
}
