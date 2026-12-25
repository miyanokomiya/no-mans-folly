import type * as Y from "yjs";
import type { AssetAPI } from "../assetAPI";

/**
 * What the remote MCP server reads and edits. These always belong to the diagram open in this tab.
 */
export type RemoteMcpTarget = {
  diagramDoc: Y.Doc;
  sheetDoc: Y.Doc;
  /** The caller is responsible for destroying the returned doc. */
  loadSheet: (sheetId: string) => Promise<Y.Doc>;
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
