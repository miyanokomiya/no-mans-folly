import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import * as Y from "yjs";
import type { RTMessageData } from "../composables/realtime/core";
import { getTokenFromLocalMcpProtocols, LOCAL_MCP_PROTOCOL } from "../composables/realtime/localMcp";
import type { Sheet } from "../models";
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
};

type SheetRequest = { sheetId: string; resolve: (update: Uint8Array) => void; reject: (e: Error) => void };

type AppConnection = {
  ws: WebSocket;
  diagramDoc: Y.Doc;
  diagramReady: boolean;
  openSheetId?: string;
  requests: Set<SheetRequest>;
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
        const update = stringToUint8Array(data.update);
        for (const req of [...current.requests]) {
          if (req.sheetId === data.id) req.resolve(update);
        }
        return;
      }
    }
  }

  function disposeConnection(target: AppConnection) {
    if (connection === target) connection = undefined;
    for (const req of [...target.requests]) {
      req.reject(new Error("The app was disconnected."));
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
   * The caller is responsible for destroying the returned doc.
   */
  async function fetchSheetDoc(sheetId: string): Promise<Y.Doc> {
    const current = getReadyConnection();
    const update = await new Promise<Uint8Array>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        current.requests.delete(req);
      };
      const req: SheetRequest = {
        sheetId,
        resolve: (val) => {
          finish();
          resolve(val);
        },
        reject: (e) => {
          finish();
          reject(e);
        },
      };
      const timer = setTimeout(() => req.reject(new Error("The app didn't respond in time.")), requestTimeout);
      current.requests.add(req);

      const emptyDoc = new Y.Doc();
      send(current, {
        type: "sheet-sync-req",
        id: sheetId,
        update: uint8ArrayToString(Y.encodeStateAsUpdate(emptyDoc)),
        sender: SERVER_CONNECTION_ID,
      });
      emptyDoc.destroy();
    });

    const doc = new Y.Doc();
    Y.applyUpdate(doc, update);
    return doc;
  }

  function sendSheetUpdate(sheetId: string, update: Uint8Array) {
    send(getReadyConnection(), {
      type: "sheet-update",
      id: sheetId,
      update: uint8ArrayToString(update),
      sender: SERVER_CONNECTION_ID,
    });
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
    sendSheetUpdate,
  };
}
export type AppBridge = ReturnType<typeof newAppBridge>;

function isAcceptable(req: IncomingMessage, option: Pick<Option, "token" | "allowedOrigins">): boolean {
  // Browsers always send "Origin" and web pages can't fake it.
  if (!req.headers.origin || !option.allowedOrigins.includes(req.headers.origin)) return false;

  const protocols = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
  const token = Buffer.from(getTokenFromLocalMcpProtocols(protocols) ?? "");
  const expected = Buffer.from(option.token);
  return token.length === expected.length && timingSafeEqual(token, expected);
}
