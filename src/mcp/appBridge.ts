import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { IRectangle } from "okageo";
import { WebSocketServer, type WebSocket } from "ws";
import * as Y from "yjs";
import type { AddSheetOption, RTMessageData, SheetPreview } from "../composables/realtime/core";
import { getTokenFromLocalMcpProtocols, LOCAL_MCP_PROTOCOL } from "../composables/realtime/localMcp";
import type { Sheet, Size } from "../models";
import type { DocOutput } from "../models/document";
import { newSheetStore } from "../stores/sheets";
import { stringToUint8Array, uint8ArrayToString } from "../utils/yjs";

const HOST = "127.0.0.1";
const APP_CONNECTION_ID = "app";
const SERVER_CONNECTION_ID = "mcp";

type Option = {
  port: number;
  token: string;
  allowedOrigins: string[];
  requestTimeout?: number;
  /** Provides files that the app doesn't have yet. "data" is encoded in base64. */
  loadAsset?: (assetId: string) => Promise<{ data: string; type: string } | undefined>;
};

type AppRequest = {
  key: string;
  /** Added to errors when the app hasn't responded. */
  unansweredNote?: string;
  resolve: (data: any) => void;
  reject: (e: Error) => void;
};

type AppConnection = {
  ws: WebSocket;
  diagramDoc: Y.Doc;
  diagramReady: boolean;
  openSheetId?: string;
  requests: Set<AppRequest>;
};

/**
 * Accepts a connection from the app and behaves as a peer of the realtime feature.
 * The app always owns the data. This keeps no sheet data and requests the latest one every time.
 */
export function newAppBridge(option: Option) {
  const requestTimeout = option.requestTimeout ?? 10000;
  let server: WebSocketServer | undefined;
  let listening: Promise<void> | undefined;
  let connection: AppConnection | undefined;
  let requestCount = 0;

  function listen(): Promise<void> {
    listening ??= new Promise<void>((resolve, reject) => {
      const wss = new WebSocketServer({
        host: HOST,
        port: option.port,
        verifyClient: ({ req }: { req: IncomingMessage }) => isAcceptable(req, option),
        handleProtocols: () => LOCAL_MCP_PROTOCOL,
      });
      wss.once("listening", () => {
        server = wss;
        resolve();
      });
      wss.on("error", (e: NodeJS.ErrnoException) => {
        // Let the next call try again since the port may be released by then.
        listening = undefined;
        reject(
          e.code === "EADDRINUSE"
            ? new Error(
                `Port ${option.port} is already in use, probably by the MCP server of another AI client. Close it, or set another port to "FOLLY_MCP_PORT".`,
              )
            : e,
        );
      });
      wss.on("connection", handleConnection);
    });
    return listening;
  }

  function handleConnection(ws: WebSocket) {
    // The latest connection wins.
    if (connection) {
      const old = connection;
      disposeConnection(old);
      old.ws.close(1000, "Replaced by another connection");
    }

    const current: AppConnection = { ws, diagramDoc: new Y.Doc(), diagramReady: false, requests: new Set() };
    connection = current;

    ws.on("message", (raw) => {
      if (connection !== current) return;
      try {
        handleMessage(current, JSON.parse(raw.toString()) as RTMessageData);
      } catch (e) {
        // Never use stdout because it's occupied by MCP.
        console.error("Failed to handle a message from the app", e);
      }
    });
    ws.on("close", () => disposeConnection(current));
    ws.on("error", (e) => console.error("WebSocket error", e));

    send(current, { type: "initial", id: APP_CONNECTION_ID });
    send(current, { type: "room", count: 2 });
  }

  function handleMessage(current: AppConnection, data: RTMessageData) {
    switch (data.type) {
      case "ping": {
        send(current, data);
        return;
      }
      case "diagram-sync-req": {
        if (!data.update) return;
        Y.applyUpdate(current.diagramDoc, stringToUint8Array(data.update));
        current.diagramReady = true;
        // The app sends the open sheet after receiving this response.
        send(current, {
          type: "diagram-sync-res",
          id: data.id,
          update: data.update,
          author: APP_CONNECTION_ID,
        });
        return;
      }
      case "diagram-update": {
        if (!data.update) return;
        Y.applyUpdate(current.diagramDoc, stringToUint8Array(data.update));
        return;
      }
      case "sheet-sync-req": {
        // The app sends this whenever it opens a sheet.
        // Unlike this, "sheet-update" can be delayed and refer to the previous sheet.
        current.openSheetId = data.id;
        return;
      }
      case "sheet-sync-res": {
        if (!data.update) return;
        const update = data.update;
        getRequests(current, getSheetRequestKey(data.id)).forEach((req) => req.resolve(update));
        return;
      }
      case "asset-req": {
        sendAsset(current, data.id).catch((e) => console.error("Failed to send the asset", e));
        return;
      }
      case "local-mcp-svg-res": {
        const { svg, error } = data;
        getRequests(current, getSvgRequestKey(data.id)).forEach((req) =>
          svg ? req.resolve(svg) : req.reject(new Error(error ?? "Failed to create SVG.")),
        );
        return;
      }
      case "local-mcp-preview-res": {
        const { preview, error } = data;
        getRequests(current, getPreviewRequestKey(data.id)).forEach((req) =>
          preview ? req.resolve(preview) : req.reject(new Error(error ?? "Failed to create the image.")),
        );
        return;
      }
      case "local-mcp-sheet-res": {
        const { sheetId, saved, error } = data;
        getRequests(current, getSheetActionRequestKey(data.id)).forEach((req) =>
          sheetId
            ? req.resolve({ sheetId, saved })
            : req.reject(
                new Error(error ?? "The app couldn't handle the request. Ask the user to reload the app to update it."),
              ),
        );
        return;
      }
      case "local-mcp-text-size-res": {
        const { size, error } = data;
        getRequests(current, getTextSizeRequestKey(data.id)).forEach((req) =>
          size ? req.resolve(size) : req.reject(new Error(error ?? "Failed to measure text.")),
        );
        return;
      }
    }
  }

  /**
   * The app requests assets missing in the workspace after receiving shapes referring to them, and saves received ones.
   */
  async function sendAsset(target: AppConnection, id: string) {
    const file = await option.loadAsset?.(id);
    if (!file || connection !== target) return;
    send(target, { type: "asset-res", id, asset: file.data, fileType: file.type });
  }

  function disposeConnection(target: AppConnection) {
    if (connection === target) connection = undefined;
    for (const req of [...target.requests]) {
      req.reject(new Error(withNote("The app was disconnected.", req.unansweredNote)));
    }
    target.diagramDoc.destroy();
  }

  function getReadyConnection(): AppConnection & { openSheetId: string } {
    if (!connection) throw new Error("The app isn't connected. Call get_connection_status to see how to connect it.");
    if (!connection.diagramReady || !connection.openSheetId) {
      throw new Error("The app is still opening the diagram. Try again in a few seconds.");
    }
    return connection as AppConnection & { openSheetId: string };
  }

  function getSheets(): { sheets: Sheet[]; openSheetId: string } {
    const { diagramDoc, openSheetId } = getReadyConnection();
    const store = newSheetStore({ ydoc: diagramDoc });
    const sheets = store.getEntities();
    store.dispose();
    return { sheets, openSheetId };
  }

  /**
   * Sends the message, and waits for the response having the same key.
   */
  function request<T>(
    key: string,
    message: RTMessageData,
    timeout = requestTimeout,
    unansweredNote?: string,
  ): Promise<T> {
    const current = getReadyConnection();
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        current.requests.delete(req);
      };
      const req: AppRequest = {
        key,
        unansweredNote,
        resolve: (val) => {
          finish();
          resolve(val);
        },
        reject: (e) => {
          finish();
          reject(e);
        },
      };
      const timer = setTimeout(
        () =>
          req.reject(
            new Error(
              withNote("The app didn't respond in time. Reload the page of the app if this continues.", unansweredNote),
            ),
          ),
        timeout,
      );
      current.requests.add(req);
      send(current, message);
    });
  }

  /**
   * The caller is responsible for destroying the returned doc.
   */
  async function fetchSheetDoc(sheetId: string): Promise<Y.Doc> {
    const emptyDoc = new Y.Doc();
    const emptyUpdate = uint8ArrayToString(Y.encodeStateAsUpdate(emptyDoc));
    emptyDoc.destroy();

    const update = await request<string>(getSheetRequestKey(sheetId), {
      type: "sheet-sync-req",
      id: sheetId,
      update: emptyUpdate,
      sender: SERVER_CONNECTION_ID,
    });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, stringToUint8Array(update));
    return doc;
  }

  /**
   * The sheet has to be open in the app.
   */
  async function fetchSvg(sheetId: string, shapeIds?: string[]): Promise<string> {
    const id = `${++requestCount}`;
    return request(getSvgRequestKey(id), { type: "local-mcp-svg-req", id, sheetId, shapeIds });
  }

  /**
   * The whole sheet is the target by default.
   */
  async function fetchPreview(
    sheetId: string,
    target: { shapeIds?: string[]; area?: IRectangle } = {},
  ): Promise<SheetPreview> {
    const id = `${++requestCount}`;
    // Sheets that aren't open and their images are loaded from the storage.
    const timeout = requestTimeout * 3;
    return request(getPreviewRequestKey(id), { type: "local-mcp-preview-req", id, sheetId, ...target }, timeout);
  }

  /**
   * Returns the size of the text wrapped at "maxWidth".
   * Only the app can measure it because it depends on the fonts of the browser.
   */
  async function measureText(doc: DocOutput, maxWidth: number): Promise<Size> {
    const id = `${++requestCount}`;
    return request(getTextSizeRequestKey(id), { type: "local-mcp-text-size-req", id, doc, maxWidth });
  }

  /**
   * Old apps ignore the option. They always add the sheet next to the open one, and open it.
   */
  async function addSheet(name: string, sheetOption: AddSheetOption = {}): Promise<string> {
    return (await requestSheetAction({ action: "add", name, ...sheetOption })).sheetId;
  }

  async function renameSheet(sheetId: string, name: string): Promise<string> {
    return (await requestSheetAction({ action: "rename", sheetId, name })).sheetId;
  }

  async function openSheet(sheetId: string): Promise<string> {
    return (await requestSheetAction({ action: "open", sheetId })).sheetId;
  }

  function requestSheetAction(
    action:
      | ({ action: "add"; name: string } & AddSheetOption)
      | { action: "rename"; sheetId: string; name: string }
      | { action: "open"; sheetId: string }
      | { action: "update"; sheetId: string; update: string },
  ): Promise<{ sheetId: string; saved?: boolean }> {
    const id = `${++requestCount}`;
    // It takes time to load sheets from remote storages.
    const timeout = action.action === "rename" ? requestTimeout : requestTimeout * 3;
    const note =
      action.action === "update"
        ? "The change may have been applied, so read the sheet before trying again."
        : undefined;
    return request(getSheetActionRequestKey(id), { type: "local-mcp-sheet-req", id, ...action }, timeout, note);
  }

  /**
   * Returns whether the change has been saved when the sheet isn't open.
   */
  async function sendSheetUpdate(sheetId: string, update: Uint8Array): Promise<{ saved?: boolean }> {
    const current = getReadyConnection();
    const encoded = uint8ArrayToString(update);
    if (current.openSheetId !== sheetId) {
      const { saved } = await requestSheetAction({ action: "update", sheetId, update: encoded });
      return { saved };
    }

    send(current, { type: "sheet-update", id: sheetId, update: encoded, sender: SERVER_CONNECTION_ID });
    return {};
  }

  /**
   * The app requests missing assets when it opens the sheet, but this server may not be running then.
   */
  async function saveAssets(sheetId: string, assetIds: string[]) {
    const current = getReadyConnection();
    if (current.openSheetId === sheetId) return;
    await Promise.all(Array.from(new Set(assetIds), (id) => sendAsset(current, id)));
  }

  function send(target: AppConnection, data: RTMessageData) {
    target.ws.send(JSON.stringify(data));
  }

  function close() {
    server?.close();
    // "close" doesn't terminate existing connections.
    connection?.ws.terminate();
  }

  return {
    listen,
    close,
    isConnected: () => !!connection,
    getSheets,
    fetchSheetDoc,
    fetchSvg,
    fetchPreview,
    measureText,
    sendSheetUpdate,
    saveAssets,
    addSheet,
    renameSheet,
    openSheet,
  };
}
export type AppBridge = ReturnType<typeof newAppBridge>;

function withNote(message: string, note?: string): string {
  return note ? `${message} ${note}` : message;
}

function getSheetRequestKey(sheetId: string): string {
  return `sheet:${sheetId}`;
}

function getSvgRequestKey(requestId: string): string {
  return `svg:${requestId}`;
}

function getSheetActionRequestKey(requestId: string): string {
  return `sheet-action:${requestId}`;
}

function getPreviewRequestKey(requestId: string): string {
  return `preview:${requestId}`;
}

function getTextSizeRequestKey(requestId: string): string {
  return `text-size:${requestId}`;
}

function getRequests(connection: AppConnection, key: string): AppRequest[] {
  return [...connection.requests].filter((req) => req.key === key);
}

function isAcceptable(req: IncomingMessage, option: Pick<Option, "token" | "allowedOrigins">): boolean {
  // Browsers always send "Origin" and web pages can't fake it.
  if (!req.headers.origin || !option.allowedOrigins.includes(req.headers.origin)) return false;

  const protocols = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
  const token = Buffer.from(getTokenFromLocalMcpProtocols(protocols) ?? "");
  const expected = Buffer.from(option.token);
  return token.length === expected.length && timingSafeEqual(token, expected);
}
