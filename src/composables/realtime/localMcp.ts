/**
 * Shared between the app and the local MCP server: "src/mcp".
 */
export const LOCAL_MCP_DEFAULT_PORT = 47291;
export const LOCAL_MCP_PROTOCOL = "no-mans-folly-mcp";
const TOKEN_PROTOCOL_PREFIX = "token.";

/**
 * Unlike peers in the realtime room, the local MCP server never saves anything.
 * => Updates having this origin should be persisted by this client.
 */
export const LOCAL_MCP_UPDATE_ORIGIN = "local-mcp-update";

/**
 * The token is sent as a subprotocol because browsers can't set custom headers to WebSocket, and URLs are likely to be logged.
 */
export function getLocalMcpProtocols(token: string): string[] {
  return [LOCAL_MCP_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${token}`];
}

export function getTokenFromLocalMcpProtocols(protocols: string[]): string | undefined {
  return protocols.find((p) => p.startsWith(TOKEN_PROTOCOL_PREFIX))?.slice(TOKEN_PROTOCOL_PREFIX.length);
}

export function isValidLocalMcpToken(token: string): boolean {
  return /^[\w-]+$/.test(token);
}
