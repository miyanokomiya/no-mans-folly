import * as Y from "yjs";
import { LOCAL_MCP_UPDATE_ORIGIN } from "./localMcp";

/**
 * Tracks only changes made via the local MCP server. Each update from the server becomes one history item.
 * Changes the user made on top of them are respected: the user's value remains when both changed the same attribute.
 * "scopes" must be ones in the same Y.Doc.
 */
export function newLocalMcpUndoManager(scopes: Y.AbstractType<any>[]): Y.UndoManager {
  return new Y.UndoManager(scopes, {
    captureTimeout: 0,
    trackedOrigins: new Set([LOCAL_MCP_UPDATE_ORIGIN]),
  });
}
