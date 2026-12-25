import * as Y from "yjs";
import type { RTMessageData } from "../composables/realtime/core";
import { LOCAL_MCP_UPDATE_ORIGIN } from "../composables/realtime/localMcp";
import type { RemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import type { Sheet } from "../models";
import { newSheetStore } from "../stores/sheets";
import { base64ToBlob } from "../utils/fileAccess";
import { type IconLibrary, newIconLibrary } from "./iconLibrary";
import { newMcpServer, type ToolBridge } from "./mcpServer";

type Option = {
  getTarget: () => RemoteMcpTarget | undefined;
  /** Requests what only the app can do, in the same format as the local MCP server. */
  requestApp: (data: RTMessageData) => Promise<RTMessageData>;
  canEdit: () => boolean;
  icons?: IconLibrary;
};

export type RemoteToolResult = { content: unknown[]; isError?: boolean };

/**
 * Runs the same tools as the local MCP server in the app.
 * The relay only passes calls and results, so that it never has to understand diagrams.
 */
export async function newRemoteMcpServer(option: Option) {
  const icons = option.icons ?? newIconLibrary({ baseUrl: process.env.ASSETS_PATH });
  const server = newMcpServer({
    bridge: newInAppBridge(option, icons),
    icons,
    version: process.env.APP_VERSION ?? "0.0.0",
    remote: { canEdit: option.canEdit },
  });

  const pending = new Map<number, { resolve: (val: any) => void; reject: (e: Error) => void }>();
  let count = 0;
  const transport: Parameters<typeof server.connect>[0] = {
    start: async () => {},
    close: async () => {},
    send: async (message) => {
      if (!("id" in message) || "method" in message) return;
      const req = pending.get(message.id as number);
      pending.delete(message.id as number);
      if ("error" in message) {
        req?.reject(new Error(message.error.message));
      } else {
        req?.resolve(message.result);
      }
    },
  };
  await server.connect(transport);

  function request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const id = ++count;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      transport.onmessage?.({ jsonrpc: "2.0", id, method, params });
    });
  }

  const info = await request<{ instructions: string }>("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "relay", version: "0.0.0" },
  });
  transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });

  return {
    instructions: info.instructions,
    listTools: async () => (await request<{ tools: unknown[] }>("tools/list", {})).tools,
    callTool: (name: string, args: unknown) =>
      request<RemoteToolResult>("tools/call", { name, arguments: args as Record<string, unknown> }),
  };
}
export type RemoteMcpServer = Awaited<ReturnType<typeof newRemoteMcpServer>>;

function newInAppBridge({ getTarget, requestApp, canEdit }: Option, icons: IconLibrary): ToolBridge {
  let count = 0;

  function getReadyTarget() {
    const target = getTarget();
    const openSheetId: string | undefined = target?.sheetDoc.meta?.sheetId;
    if (!target || !openSheetId) {
      throw new Error("The app is still opening the diagram. Try again in a few seconds.");
    }
    return { ...target, openSheetId };
  }

  function getSheets(): { sheets: Sheet[]; openSheetId: string } {
    const { diagramDoc, openSheetId } = getReadyTarget();
    const doc = cloneDoc(diagramDoc);
    const store = newSheetStore({ ydoc: doc });
    const sheets = store.getEntities();
    store.dispose();
    doc.destroy();
    return { sheets, openSheetId };
  }

  async function request<T extends RTMessageData["type"]>(data: RTMessageData, type: T) {
    const res = await requestApp(data);
    if (res.type !== type) throw new Error("Failed to handle the request.");
    if ("error" in res && res.error) throw new Error(res.error);
    return res as Extract<RTMessageData, { type: T }>;
  }

  async function requestSheetAction(
    action:
      | { action: "add"; name: string }
      | { action: "rename"; sheetId: string; name: string }
      | { action: "open"; sheetId: string },
  ): Promise<string> {
    const res = await request({ type: "local-mcp-sheet-req", id: `${++count}`, ...action }, "local-mcp-sheet-res");
    return res.sheetId!;
  }

  return {
    listen: async () => {},
    isConnected: () => true,
    getSheets,
    fetchSheetDoc: async (sheetId) => {
      const { sheetDoc, openSheetId, loadSheet } = getReadyTarget();
      return sheetId === openSheetId ? cloneDoc(sheetDoc) : loadSheet(sheetId);
    },
    fetchSvg: async (sheetId, shapeIds) => {
      const id = `${++count}`;
      return (await request({ type: "local-mcp-svg-req", id, sheetId, shapeIds }, "local-mcp-svg-res")).svg!;
    },
    fetchPreview: async (sheetId, target = {}) => {
      const id = `${++count}`;
      const res = await request({ type: "local-mcp-preview-req", id, sheetId, ...target }, "local-mcp-preview-res");
      return res.preview!;
    },
    measureText: async (doc, maxWidth) => {
      const id = `${++count}`;
      return (await request({ type: "local-mcp-text-size-req", id, doc, maxWidth }, "local-mcp-text-size-res")).size!;
    },
    sendSheetUpdate: (sheetId, update) => {
      const { sheetDoc, openSheetId } = getReadyTarget();
      if (sheetId !== openSheetId) throw new Error("The user switched sheets. Nothing was changed.");
      // The user can turn it off while the update is being created.
      if (!canEdit()) throw new Error("The user stopped editing by AI. Nothing was changed.");
      // This origin lets the user undo it by "Undo AI edit".
      Y.applyUpdate(sheetDoc, update, LOCAL_MCP_UPDATE_ORIGIN);
    },
    addSheet: (name) => requestSheetAction({ action: "add", name }),
    renameSheet: (sheetId, name) => requestSheetAction({ action: "rename", sheetId, name }),
    openSheet: (sheetId) => requestSheetAction({ action: "open", sheetId }),
    saveAssets: async (assetIds) => {
      const { assetAPI } = getReadyTarget();
      for (const assetId of new Set(assetIds)) {
        const file = await icons.getFileByAssetId(assetId);
        if (file) await assetAPI.saveAsset(assetId, base64ToBlob(file.data, file.type));
      }
    },
  };
}

function cloneDoc(src: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(src));
  return doc;
}
