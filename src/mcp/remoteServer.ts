import * as Y from "yjs";
import type { AddSheetOption, RTMessageData } from "../composables/realtime/core";
import { LOCAL_MCP_UPDATE_ORIGIN } from "../composables/realtime/localMcp";
import type { RemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import type { Sheet } from "../models";
import { newSheetStore } from "../stores/sheets";
import { base64ToBlob } from "../utils/fileAccess";
import { cloneDoc, isApplicable } from "../utils/yjs";
import { type IconLibrary, newIconLibrary } from "./iconLibrary";
import { newMcpServer, type ToolBridge } from "./mcpServer";

type Option = {
  getTarget: () => RemoteMcpTarget | undefined;
  /** Requests what only the app can do, in the same format as the local MCP server. */
  requestApp: (data: RTMessageData) => Promise<RTMessageData>;
  /** Whether the user allows editing. */
  canEdit: () => boolean;
  /** Whether the user is doing something that conflicts with editing. e.g. opening a workspace */
  isBlocked: () => boolean;
  /** Nothing can be changed after this is aborted. */
  signal: AbortSignal;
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
    remote: { assertEditable: () => assertEditable(option) },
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

  const { tools } = await request<{ tools: { name: string }[] }>("tools/list", {});

  return {
    instructions: info.instructions,
    tools,
    callTool: async (name: string, args: unknown) => {
      // The relay can be newer than this tab.
      if (!tools.some((t) => t.name === name)) {
        throw new Error(`This tab doesn't have the tool "${name}". Ask the user to reload the app to update it.`);
      }
      const result = await request<RemoteToolResult>("tools/call", {
        name,
        arguments: args as Record<string, unknown>,
      });
      if (result.isError && JSON.stringify(result.content).includes("Unrecognized key")) {
        const text =
          "When the definition of the tool has this key, this tab is older than it. Ask the user to reload the app to update it.";
        return { ...result, content: [...result.content, { type: "text", text }] };
      }
      return result;
    },
  };
}

function assertEditable({ getTarget, canEdit, isBlocked, signal }: Option) {
  if (signal.aborted) throw new Error("The app was disconnected. Nothing was changed.");
  if (!canEdit()) {
    throw new Error(
      'The user hasn\'t allowed editing, so nothing was changed. Ask them to turn on "Allow editing" under "AI access" in the "AI" tab of the app, if they want you to change the diagram.',
    );
  }
  if (isBlocked()) {
    throw new Error(
      "The user is opening or saving a workspace, so nothing was changed. Ask them to finish it before trying again.",
    );
  }
  if (!getTarget()?.ready) {
    throw new Error("The app is still loading the diagram, so nothing was changed. Try again in a few seconds.");
  }
}

export type RemoteMcpServer = Awaited<ReturnType<typeof newRemoteMcpServer>>;

function newInAppBridge(option: Option, icons: IconLibrary): ToolBridge {
  const { getTarget, requestApp } = option;
  let count = 0;
  // Copied diagrams can have the same sheet, so that IDs of sheets aren't enough to identify the target.
  const diagramOfSheets = new WeakMap<Y.Doc, Y.Doc>();

  function assertSameDiagram(diagramDoc?: Y.Doc) {
    if (diagramDoc === getReadyTarget().diagramDoc) return;
    throw new Error("The user opened another diagram. Call list_sheets to see what is open now.");
  }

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
      | ({ action: "add"; name: string } & AddSheetOption)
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
      const { diagramDoc, sheetDoc, openSheetId, loadFailed, loadSheet } = getReadyTarget();
      if (sheetId !== openSheetId) {
        const doc = await loadSheet(sheetId).catch((e) => {
          throw new Error("The app couldn't load this sheet from the storage.", { cause: e });
        });
        try {
          assertSameDiagram(diagramDoc);
        } catch (e) {
          doc.destroy();
          throw e;
        }
        diagramOfSheets.set(doc, diagramDoc);
        return doc;
      }
      // It looks empty, and changes on it would overwrite its content in the storage.
      if (loadFailed)
        throw new Error("The app couldn't load this sheet from the storage. Ask the user to open it again.");
      const doc = cloneDoc(sheetDoc);
      diagramOfSheets.set(doc, diagramDoc);
      return doc;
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
    sendSheetUpdate: async (sheetId, update, readDoc) => {
      // The situation can change while the update is being created.
      assertEditable(option);
      assertSameDiagram(diagramOfSheets.get(readDoc));
      const { sheetDoc, openSheetId, loadFailed, updateUnopenedSheet } = getReadyTarget();
      if (sheetId !== openSheetId) return updateUnopenedSheet(sheetId, update, () => assertEditable(option));
      if (loadFailed) throw new Error("The app couldn't load this sheet from the storage. Nothing was changed.");
      assertApplicable(sheetDoc, update);
      // This origin lets the user undo it by "Undo AI edit".
      Y.applyUpdate(sheetDoc, update, LOCAL_MCP_UPDATE_ORIGIN);
      return {};
    },
    addSheet: (name, sheetOption) => requestSheetAction({ action: "add", name, ...sheetOption }),
    renameSheet: (sheetId, name) => requestSheetAction({ action: "rename", sheetId, name }),
    openSheet: (sheetId) => requestSheetAction({ action: "open", sheetId }),
    saveAssets: async (_, assetIds) => {
      const { assetAPI } = getReadyTarget();
      for (const assetId of new Set(assetIds)) {
        const file = await icons.getFileByAssetId(assetId);
        if (!file) continue;
        assertEditable(option);
        if (getReadyTarget().assetAPI !== assetAPI) {
          throw new Error("The user opened another workspace. Nothing was changed.");
        }
        await assetAPI.saveAsset(assetId, base64ToBlob(file.data, file.type));
      }
    },
  };
}

/**
 * The doc is replaced when the user cleans the sheet up, and updates for the previous one can't be applied to it.
 */
function assertApplicable(sheetDoc: Y.Doc, update: Uint8Array) {
  if (isApplicable(sheetDoc, update)) return;
  throw new Error("The sheet was replaced, so nothing was changed. Read it before trying again.");
}
