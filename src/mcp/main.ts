import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { LOCAL_MCP_DEFAULT_PORT } from "../composables/realtime/localMcp";
import { newAppBridge } from "./appBridge";
import { DEFAULT_EXPORT_DIR, saveExportedSvg } from "./exportFile";
import { newIconLibrary } from "./iconLibrary";
import { newMcpServer } from "./mcpServer";
import packageInfo from "./package/package.json";
import { DEFAULT_TOKEN_PATH, loadOrCreateToken } from "./token";

// Never use stdout because it's occupied by MCP.

const DEFAULT_ORIGINS = "https://no-mans-folly.com,http://localhost:5173";

function getPort(): number {
  const port = Number(process.env.FOLLY_MCP_PORT || LOCAL_MCP_DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid FOLLY_MCP_PORT: ${process.env.FOLLY_MCP_PORT}`);
  }
  return port;
}

const port = getPort();
const token = loadOrCreateToken(process.env.FOLLY_MCP_TOKEN_FILE || DEFAULT_TOKEN_PATH);
const allowedOrigins = (process.env.FOLLY_MCP_ORIGINS || DEFAULT_ORIGINS).split(",").map((o) => o.trim());
const exportDir = process.env.FOLLY_MCP_EXPORT_DIR || DEFAULT_EXPORT_DIR;
const icons = newIconLibrary({ baseUrl: process.env.FOLLY_MCP_ASSETS_URL || undefined });
const bridge = newAppBridge({ port, token, allowedOrigins, loadAsset: icons.getFileByAssetId });

// Each tool tries again, so the server can start even when the port is in use.
bridge.listen().then(
  () => console.error(`No-man's folly MCP server is waiting for the app on port ${port}.`),
  (e) => console.error(e.message),
);

const local = { port, token, saveSvg: (name: string, svg: string) => saveExportedSvg(exportDir, name, svg) };
serveStdio(() => newMcpServer({ bridge, icons, version: packageInfo.version, local }), {
  onerror: (e) => console.error(e),
});

// The WebSocket server keeps the process alive unless it's closed along with the AI client.
process.stdin.once("end", () => bridge.close());
process.stdin.once("close", () => bridge.close());
