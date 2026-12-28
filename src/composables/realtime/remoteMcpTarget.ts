import type * as Y from "yjs";
import type { AssetAPI } from "../assetAPI";

/**
 * What the remote MCP server reads and edits. These always belong to the diagram open in this tab.
 * This is available even when the remote MCP server isn't used.
 */
export type RemoteMcpTarget = {
  diagramDoc: Y.Doc;
  sheetDoc: Y.Doc;
  /** Set false while a sheet or a diagram is being loaded. */
  ready: boolean;
  /** Set true when the storage failed to load the open sheet. */
  loadFailed: boolean;
  /** This throws when the storage fails. The caller is responsible for destroying the returned doc. */
  loadSheet: (sheetId: string) => Promise<Y.Doc>;
  /**
   * Changes the sheet that isn't open. "saved" is false when the change is still waiting to be saved.
   * This throws when nothing was changed. e.g. the user has opened the sheet
   * "assertAllowed" is called right before the change, because the situation can change while the sheet is being loaded.
   */
  updateUnopenedSheet: (sheetId: string, update: Uint8Array, assertAllowed?: () => void) => Promise<{ saved: boolean }>;
  /** Tells that the sheet has just been created in this tab, so that being empty doesn't mean lacking its content. */
  markSheetAsNew: (sheetId: string) => void;
  assetAPI: AssetAPI;
};
let target: RemoteMcpTarget | undefined;

export function setRemoteMcpTarget(val: RemoteMcpTarget): () => void {
  target = val;
  return () => {
    if (target === val) target = undefined;
  };
}

export function getRemoteMcpTarget(): RemoteMcpTarget | undefined {
  return target;
}
