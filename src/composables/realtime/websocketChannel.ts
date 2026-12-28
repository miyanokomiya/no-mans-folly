import * as Y from "yjs";
import { Size } from "../../models";
import { DocOutput } from "../../models/document";
import { AddSheetOption, RealtimeHandler, RTMessageData, SheetPreview, UserAwareness } from "./core";
import { IRectangle } from "okageo";
import {
  cloneDoc,
  encodeStateAsUpdateWithGC,
  hasUpdates,
  isIncomplete,
  stringToUint8Array,
  uint8ArrayToString,
} from "../../utils/yjs";
import { newCallback } from "../../utils/stateful/reactives";
import { base64ToBlob, blobToBase64 } from "../../utils/fileAccess";
import { generateUIColorFromInteger } from "../../utils/color";
import { generateSimpleIntegerHash } from "../../utils/hash";
import { newThrottle } from "../../utils/stateful/throttle";
import { getLocalMcpProtocols, LOCAL_MCP_UPDATE_ORIGIN } from "./localMcp";

const WS_ENDPOINT = process.env.API_HOST!.replace(/^http(s?):/, "ws$1:") + "ws";
export const WS_UPDATE_ORIGIN = "ws-update";
// This is used to idenfity if the message is originated by this client
let connectionId: string | undefined = undefined;

export type WSClient = {
  kind: "room" | "local-mcp";
  client: WebSocket;
  id: string;
  count: number;
  /** What others in the room show. Members joining it open this diagram. */
  diagram?: { id?: string };
  awareness: Map<string, UserAwareness>;
};
let client: WSClient | undefined;
// The latest attempt that hasn't been opened yet
let pendingSocket: WebSocket | undefined;
let myAwareness: Omit<UserAwareness, "id" | "color"> | undefined;

export const websocketCallback = newCallback<WSClient | undefined>();
export const websocketAssetCallback = newCallback<{ id: string; asset: Blob; saveError?: unknown }>();

// Only for the local MCP server. Peers in rooms may not have the asset yet, so requests to them shouldn't be omitted.
const ASSET_REQUEST_LIFETIME = 5000;
const requestedAssets = new Map<string, number>();
const SHEET_SYNC_TIMEOUT = 5000;
// Others may have newer content than the first one.
const SHEET_SYNC_GRACE_PERIOD = 500;
const messageCallback = newCallback<MessageEvent>();
export const awarenessCallback = newCallback();
let keepAliveTimer: number | undefined = undefined;

function setClient(val: WSClient | undefined) {
  client = val;
  websocketCallback.dispatch(client);
  awarenessCallback.dispatch();
  resetKeepAliveTimer();
}

function setRoomDiagram(id?: string) {
  if (!client || (client.diagram && client.diagram.id === id)) return;
  setClient({ ...client, diagram: { id } });
}

// Diagrams saved by old versions may not have IDs.
function isDifferentDiagram(a?: string, b?: string): boolean {
  return !!a && !!b && a !== b;
}

export function getWebsocketClient(): WSClient | undefined {
  return client;
}

function resetKeepAliveTimer() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
  }
  if (!client) return;

  keepAliveTimer = setInterval(() => {
    postWSMessage({ type: "ping" });
  }, 1000 * 70) as any;
}

export async function initWSClient(props: { canHost: boolean; roomId: string; onClose?: () => void }) {
  closeWSClient();
  const encodedRoomId = encodeURI(props.roomId);
  const preClient = new WebSocket(`${WS_ENDPOINT}/room?id=${encodedRoomId}&canHost=${props.canHost ? 1 : 0}`);
  return openWSClient(preClient, { kind: "room", id: props.roomId, onClose: props.onClose });
}

/**
 * The local MCP server behaves as a peer in the room.
 * => Only one connection is available at a time, so this and the realtime room are exclusive.
 */
export async function initLocalMcpClient(props: { port: number; token: string; onClose?: () => void }) {
  closeWSClient();
  const preClient = new WebSocket(`ws://127.0.0.1:${props.port}`, getLocalMcpProtocols(props.token));
  return openWSClient(preClient, { kind: "local-mcp", id: "local-mcp", onClose: props.onClose });
}

function openWSClient(preClient: WebSocket, props: Pick<WSClient, "kind" | "id"> & { onClose?: () => void }) {
  pendingSocket = preClient;
  return new Promise<void>((resolve, reject) => {
    preClient?.addEventListener("error", (e) => {
      if (pendingSocket === preClient) pendingSocket = undefined;
      reject(e);
    });
    if (props.onClose) {
      preClient?.addEventListener("close", () => {
        // Ignore the old connection when another one has been established.
        if (client?.client !== preClient) return;
        closeWSClient();
        props.onClose?.();
      });
    }
    preClient?.addEventListener(
      "open",
      () => {
        // Opening can take a while, and another attempt can be made in the meantime.
        if (pendingSocket !== preClient) {
          preClient.close();
          reject(new Error("The connection was canceled."));
          return;
        }

        pendingSocket = undefined;
        requestedAssets.clear();
        const nextClient = {
          kind: props.kind,
          client: preClient,
          id: props.id,
          count: 0,
          awareness: new Map<string, UserAwareness>(),
        };
        setClient(nextClient);
        preClient.addEventListener("message", messageCallback.dispatch);
        resolve();
      },
      { once: true },
    );
  });
}

export function closeWSClient() {
  // Closing the pending one makes its promise rejected.
  const canceled = pendingSocket;
  pendingSocket = undefined;
  canceled?.close();

  if (!client) return;

  connectionId = undefined;
  client.client.removeEventListener("message", messageCallback.dispatch);
  client.client.close();
  setClient(undefined);
}

export function postWSMessage(data: RTMessageData) {
  try {
    // Needless to initialize the client unless listening
    client?.client.send(JSON.stringify(data));
  } catch (e: any) {
    console.error(e);
    if (e?.message?.includes("CLOSING or CLOSED")) {
      closeWSClient();
    }
  }
}

/**
 * - Synchronize diagrams unless their IDs are different.
 * - Synchronize sheets having the same ID.
 */
export const newWSChannel: RealtimeHandler = (props) => {
  let closed = false;

  function onDiagramUpdate(update: Uint8Array, origin: string) {
    if (closed || isReceivedUpdate(origin)) return;

    postWSMessage({
      type: "diagram-update",
      id: props.diagramDoc.meta.diagramId,
      update: uint8ArrayToString(update),
    } as RTMessageData);
  }

  // Avoid frequent sheet update messagings especially for text editing.
  let sheetUpdates: Uint8Array[] = [];
  function postSheetUpdate() {
    if (sheetUpdates.length === 0) return;

    postWSMessage({
      type: "sheet-update",
      id: props.sheetDoc.meta.sheetId,
      update: uint8ArrayToString(Y.mergeUpdates(sheetUpdates)),
    } as RTMessageData);
    sheetUpdates = [];
  }
  const postSheetUpdateThrottle = newThrottle(postSheetUpdate, 2000, true);
  function onSheetUpdate(update: Uint8Array, origin: string) {
    if (closed || isReceivedUpdate(origin)) return;

    sheetUpdates.push(update);
    postSheetUpdateThrottle();
  }

  function isOtherDiagram(id?: string): boolean {
    return isDifferentDiagram(id, props.diagramDoc.meta.diagramId);
  }

  props.diagramDoc.on("update", onDiagramUpdate);
  props.sheetDoc.on("update", onSheetUpdate);

  async function onMessage(e: MessageEvent) {
    if (closed || !client) return;

    const data = JSON.parse(e.data) as RTMessageData;
    const requester = client.client;
    resetKeepAliveTimer();

    // Preparation events
    switch (data.type) {
      case "initial": {
        connectionId = data.id;
        requestDiagramSync(props.diagramDoc.meta.diagramId, encodeStateAsUpdateWithGC(props.diagramDoc));
        return;
      }
      case "room": {
        setClient({ ...client, count: data.count });
        return;
      }
    }

    // Other events should wait for "connectionId"
    if (!connectionId) return;

    switch (data.type) {
      case "diagram-sync-req": {
        if (!data.update) return;

        if (data.id === props.diagramDoc.meta.diagramId) {
          // Broadcast the diagram update for other members
          postWSMessage({
            type: "diagram-update",
            id: data.id,
            update: data.update,
          } as RTMessageData);

          // Merge the requester's diagram then return it to them
          Y.applyUpdate(props.diagramDoc, stringToUint8Array(data.update));
          postWSMessage({
            type: "diagram-sync-res",
            id: data.id,
            update: uint8ArrayToString(Y.encodeStateAsUpdate(props.diagramDoc)),
            author: data.sender,
            awareness: getAwarenessListWithMine(),
          } as RTMessageData);
        } else {
          // Discard the requester's diagram and let them open current one
          postWSMessage({
            type: "diagram-open",
            id: props.diagramDoc.meta.diagramId,
            update: uint8ArrayToString(Y.encodeStateAsUpdate(props.diagramDoc)),
            author: data.sender,
            awareness: getAwarenessListWithMine(),
          } as RTMessageData);
        }
        // The requester opens the current diagram in both cases.
        setRoomDiagram(props.diagramDoc.meta.diagramId);
        return;
      }
      case "diagram-sync-res": {
        if (!data.update || isOtherDiagram(data.id)) return;

        Y.applyUpdate(props.diagramDoc, stringToUint8Array(data.update), WS_UPDATE_ORIGIN);
        requestSheetSync(props.sheetDoc.meta.sheetId, Y.encodeStateAsUpdate(props.sheetDoc));
        setAwarenessList(data.awareness);
        setRoomDiagram(data.id);
        return;
      }
      case "diagram-open": {
        if (!data.update) return;

        setRoomDiagram(data.id);
        props.openDiagram(stringToUint8Array(data.update));
        setAwarenessList(data.awareness);
        return;
      }
      case "diagram-update": {
        if (!data.update || isOtherDiagram(data.id)) return;

        Y.applyUpdate(props.diagramDoc, stringToUint8Array(data.update), WS_UPDATE_ORIGIN);
        keepAwarenessAlive(data.sender);
        return;
      }
      case "sheet-sync-req": {
        if (!data.update) return;

        const isCurrentSheet = props.sheetDoc.meta.sheetId === data.id;
        if (isCurrentSheet && props.sheetLoadFailed) {
          // Don't respond, because the requester would regard the response as the whole content.
          props.saveSheet(data.id, stringToUint8Array(data.update));
          return;
        }

        let sheet: Y.Doc;
        try {
          sheet = isCurrentSheet ? props.sheetDoc : await props.loadSheet(data.id);
        } catch (e) {
          console.error("Failed to load the requested sheet: ", data.id, e);
          return;
        }

        // The connection can be replaced while loading the sheet.
        if (client?.client !== requester) {
          if (!isCurrentSheet) sheet.destroy();
          return;
        }

        // Merge and return the sheet to the requester
        const update = stringToUint8Array(data.update);
        let changed = false;
        if (!isCurrentSheet) sheet.once("update", () => (changed = true));
        Y.applyUpdate(sheet, update, WS_UPDATE_ORIGIN);
        // The requester may have changed it while being disconnected.
        if (changed) props.saveSheet(data.id, update);
        postWSMessage({
          type: "sheet-sync-res",
          id: data.id,
          update: uint8ArrayToString(Y.encodeStateAsUpdate(sheet)),
          author: data.sender,
        } as RTMessageData);

        if (!isCurrentSheet) {
          sheet.destroy();
        }
        return;
      }
      case "sheet-update":
      case "sheet-sync-res": {
        if (!data.update) return;

        // The doc that couldn't be loaded can't take updates depending on its content.
        if (data.id === props.sheetDoc.meta.sheetId && !props.sheetLoadFailed) {
          Y.applyUpdate(
            props.sheetDoc,
            stringToUint8Array(data.update),
            client.kind === "local-mcp" ? LOCAL_MCP_UPDATE_ORIGIN : WS_UPDATE_ORIGIN,
          );
        } else {
          props.saveSheet(data.id, stringToUint8Array(data.update));
        }
        keepAwarenessAlive(data.sender);
        return;
      }
      case "asset-req": {
        const file = await props.assetAPI.loadAsset(data.id).catch((e) => {
          console.warn("Failed to load the requested asset: ", data.id, e);
          return undefined;
        });
        if (!file) return;

        const asset = await blobToBase64(file);
        if (client?.client !== requester) return;

        postWSMessage({
          type: "asset-res",
          id: data.id,
          asset,
          fileType: file.type,
          author: data.sender,
        } as RTMessageData);
        return;
      }
      case "asset-res": {
        if (!data.asset || !data.fileType) return;

        const asset = base64ToBlob(data.asset, data.fileType);
        let saveError: unknown;
        try {
          await props.assetAPI.saveAsset(data.id, asset);
        } catch (e) {
          console.error("Failed to save the received asset", e);
          saveError = e ?? new Error("Failed to save the received asset");
        }
        // Avoid failing repeatedly in a short time.
        if (!saveError) requestedAssets.delete(data.id);
        websocketAssetCallback.dispatch({ id: data.id, asset, saveError });
        return;
      }
      case "awareness": {
        if (!data.sender) return;

        const current = client.awareness.get(data.sender);
        if (current && data.closed) {
          client.awareness.delete(data.sender);
          awarenessCallback.dispatch();
          return;
        }

        const color = current?.color ?? generateUIColorFromInteger(generateSimpleIntegerHash(data.sender));
        client.awareness.set(data.sender, {
          id: data.sender,
          sheetId: data.sheetId,
          shapeIds: data.shapeIds,
          color,
        });
        awarenessCallback.dispatch();
        return;
      }
    }
  }
  messageCallback.bind(onMessage);

  return {
    close() {
      if (closed) return;

      props.diagramDoc.off("update", onDiagramUpdate);
      props.sheetDoc.off("update", onSheetUpdate);
      messageCallback.unbind(onMessage);
      closed = true;
    },
  };
};

/**
 * Ignores requests from the realtime room, since they're available only for the local MCP server.
 */
export function watchLocalMcpRequests(handlers: {
  createSvg: (sheetId: string, shapeIds?: string[]) => Promise<string>;
  createPreview: (sheetId: string, target: { shapeIds?: string[]; area?: IRectangle }) => Promise<SheetPreview>;
  measureText: (doc: DocOutput, maxWidth: number) => Size;
}): () => void {
  async function createResponse(data: RTMessageData): Promise<RTMessageData | undefined> {
    switch (data.type) {
      case "local-mcp-svg-req":
        try {
          const svg = await handlers.createSvg(data.sheetId, data.shapeIds);
          return { type: "local-mcp-svg-res", id: data.id, svg };
        } catch (e: any) {
          return { type: "local-mcp-svg-res", id: data.id, error: e?.message || "Failed to create SVG." };
        }
      case "local-mcp-preview-req":
        try {
          const { sheetId, shapeIds, area } = data;
          const preview = await handlers.createPreview(sheetId, { shapeIds, area });
          return { type: "local-mcp-preview-res", id: data.id, preview };
        } catch (e: any) {
          return { type: "local-mcp-preview-res", id: data.id, error: e?.message || "Failed to create the image." };
        }
      case "local-mcp-text-size-req":
        try {
          return { type: "local-mcp-text-size-res", id: data.id, size: handlers.measureText(data.doc, data.maxWidth) };
        } catch (e: any) {
          return { type: "local-mcp-text-size-res", id: data.id, error: e?.message || "Failed to measure text." };
        }
      default:
        return;
    }
  }

  return bindLocalMcpRequests(createResponse);
}

/**
 * Sheets should be ready to be edited when these handlers finish.
 */
export function watchLocalMcpSheetRequests(handlers: {
  addSheet: (name: string, option: AddSheetOption) => Promise<string>;
  renameSheet: (sheetId: string, name: string) => Promise<void>;
  openSheet: (sheetId: string) => Promise<void>;
  updateUnopenedSheet: (sheetId: string, update: Uint8Array) => Promise<{ saved: boolean }>;
}): () => void {
  async function handleRequest(
    data: RTMessageData & { type: "local-mcp-sheet-req" },
  ): Promise<{ sheetId: string; saved?: boolean }> {
    switch (data.action) {
      case "add":
        return { sheetId: await handlers.addSheet(data.name, { nextTo: data.nextTo, background: data.background }) };
      case "rename":
        await handlers.renameSheet(data.sheetId, data.name);
        return { sheetId: data.sheetId };
      case "open":
        await handlers.openSheet(data.sheetId);
        return { sheetId: data.sheetId };
      case "update": {
        const { saved } = await handlers.updateUnopenedSheet(data.sheetId, stringToUint8Array(data.update));
        return { sheetId: data.sheetId, saved };
      }
    }
  }

  return bindLocalMcpRequests(async (data) => {
    if (data.type !== "local-mcp-sheet-req") return;
    try {
      return { type: "local-mcp-sheet-res", id: data.id, ...(await handleRequest(data)) };
    } catch (e: any) {
      return { type: "local-mcp-sheet-res", id: data.id, error: e?.message || "Failed to handle the sheet." };
    }
  });
}

type CreateMcpResponse = (data: RTMessageData) => Promise<RTMessageData | undefined>;
const mcpResponseCreators = new Set<CreateMcpResponse>();

/**
 * Handles the request in the same way as one from the local MCP server.
 * This is for the remote MCP server, which runs in this app and doesn't depend on the connection here.
 */
export async function handleMcpRequest(data: RTMessageData): Promise<RTMessageData> {
  for (const createResponse of mcpResponseCreators) {
    const res = await createResponse(data);
    if (res) return res;
  }
  throw new Error("The app isn't ready. Try again in a few seconds.");
}

function bindLocalMcpRequests(createResponse: CreateMcpResponse): () => void {
  mcpResponseCreators.add(createResponse);
  const unbind = messageCallback.bind(async (e) => {
    const requester = client;
    if (requester?.kind !== "local-mcp") return;

    const res = await createResponse(JSON.parse(e.data) as RTMessageData);
    // The connection can be replaced while creating the response.
    if (res && client?.client === requester.client) postWSMessage(res);
  });
  return () => {
    mcpResponseCreators.delete(createResponse);
    unbind();
  };
}

// Received updates shouldn't be sent back.
function isReceivedUpdate(origin: string): boolean {
  if (origin === WS_UPDATE_ORIGIN) return true;
  // The remote MCP server uses the same origin, but peers in the room haven't received its updates.
  return origin === LOCAL_MCP_UPDATE_ORIGIN && client?.kind === "local-mcp";
}

function requestDiagramSync(id: string, update: Uint8Array) {
  postWSMessage({
    type: "diagram-sync-req",
    id,
    update: uint8ArrayToString(update),
  });
}

export function requestSheetSync(id: string, update: Uint8Array) {
  postWSMessage({
    type: "sheet-sync-req",
    id,
    update: uint8ArrayToString(update),
  });
}

/**
 * Returns true when others are in the same realtime room.
 */
export function hasRoomPeers(): boolean {
  return client?.kind === "room" && client.count > 1;
}

/**
 * Returns true when others in the room show the diagram.
 * Sheets of other diagrams should never be sent, because copied diagrams can have sheets of the same ID.
 */
function isDiagramInRoom(diagramId?: string): boolean {
  return hasRoomPeers() && !!client?.diagram && !isDifferentDiagram(client.diagram.id, diagramId);
}

// Sheets that aren't open and have been synced with others via the connection.
type SyncedSheets = { finished: Set<string>; inProgress: Map<string, Promise<void>> };
const syncedSheetsMap = new WeakMap<WebSocket, SyncedSheets>();

/**
 * Members miss changes made while they are disconnected, so each sheet has to be synced once per connection.
 */
export function shouldSyncSheetWithRoom(diagramId: string | undefined, sheetId: string): boolean {
  return !!client && isDiagramInRoom(diagramId) && !syncedSheetsMap.get(client.client)?.finished.has(sheetId);
}

/**
 * Lets sheets be synced again. Call this when messages from the room may have been ignored.
 */
export function resetSyncedSheets() {
  // Ones in progress shouldn't be regarded as synced either.
  if (client) syncedSheetsMap.delete(client.client);
}

/**
 * Exchanges the content of the sheet that isn't open with others, and waits for their responses.
 * The channel passes responses to "saveSheet" before this finishes.
 * "doc" should have the current content in this browser.
 */
export async function syncSheetWithRoom(diagramId: string | undefined, sheetId: string, doc: Y.Doc): Promise<void> {
  if (!client || !isDiagramInRoom(diagramId)) return;

  const room = client.client;
  const synced = syncedSheetsMap.get(room) ?? { finished: new Set(), inProgress: new Map() };
  syncedSheetsMap.set(room, synced);
  const inProgress = synced.inProgress.get(sheetId);
  if (inProgress) return inProgress;

  const syncing = exchangeSheet(room, sheetId, doc).then((left) => {
    synced.inProgress.delete(sheetId);
    if (!left) synced.finished.add(sheetId);
  });
  synced.inProgress.set(sheetId, syncing);
  return syncing;
}

/**
 * Returns true when this or all others left the room before responding.
 */
function exchangeSheet(room: WebSocket, id: string, doc: Y.Doc): Promise<boolean> {
  return new Promise((resolve) => {
    let count = 0;
    const finish = (left = false) => {
      clearTimeout(timer);
      unbindMessage();
      unbindClient();
      resolve(left);
    };
    let timer = setTimeout(finish, SHEET_SYNC_TIMEOUT);
    const unbindMessage = messageCallback.bind((e) => {
      const data = JSON.parse(e.data) as RTMessageData;
      if (data.type !== "sheet-sync-res" || data.id !== id || !data.update) return;

      count++;
      // The number of members can include ones who have just left.
      if (!client || count >= client.count - 1) {
        finish();
        return;
      }

      // Members who don't have the latest content return what they were sent, so that others should be waited for.
      const update = stringToUint8Array(data.update);
      if (hasUpdates(doc, [update])) return;
      const merged = cloneDoc(doc);
      Y.applyUpdate(merged, update);
      if (!isIncomplete(merged)) {
        clearTimeout(timer);
        timer = setTimeout(finish, SHEET_SYNC_GRACE_PERIOD);
      }
      merged.destroy();
    });
    const unbindClient = websocketCallback.bind(() => {
      if (client?.client !== room || !hasRoomPeers()) finish(true);
    });
    requestSheetSync(id, Y.encodeStateAsUpdate(doc));
  });
}

/**
 * Sends the update of the sheet that isn't open to others in the room, unless they show another diagram.
 */
export function postUnopenedSheetUpdate(diagramId: string | undefined, sheetId: string, update: Uint8Array) {
  if (!isDiagramInRoom(diagramId)) return;
  postWSMessage({ type: "sheet-update", id: sheetId, update: uint8ArrayToString(update) });
}

export function postConnectionInfo(canHost: boolean) {
  postWSMessage({
    type: "connection",
    canHost,
  });
}

export function requestAssetSync(assetId: string) {
  if (client?.kind === "local-mcp") {
    const requestedAt = requestedAssets.get(assetId);
    if (requestedAt !== undefined && Date.now() - requestedAt < ASSET_REQUEST_LIFETIME) return;
    requestedAssets.set(assetId, Date.now());
  }
  postWSMessage({
    type: "asset-req",
    id: assetId,
  });
}

export function sendAwareness(data: Omit<UserAwareness, "id" | "color">) {
  myAwareness = {
    sheetId: data.sheetId,
    shapeIds: data.shapeIds,
  };
  postWSMessage({
    type: "awareness",
    ...myAwareness,
  });
  resetKeepAliveTimer();
}

function keepAwarenessAlive(id?: string) {
  if (!client || !id) return;

  const a = client.awareness.get(id);
  if (a) {
    client.awareness.set(id, a);
    awarenessCallback.dispatch();
  }
}

function getAwarenessListWithMine() {
  if (!client || !connectionId) return;

  const list = Array.from(client.awareness.values()).map<Omit<UserAwareness, "color">>((a) => ({
    id: a.id,
    sheetId: a.sheetId,
    shapeIds: a.shapeIds,
  }));
  if (myAwareness) {
    list.push({ ...myAwareness, id: connectionId });
  }
  return list;
}

function setAwarenessList(list?: Omit<UserAwareness, "color">[]) {
  if (!client || !list || list.length === 0) return;

  for (const a of list) {
    const current = client.awareness.get(a.id);
    const color = current?.color ?? generateUIColorFromInteger(generateSimpleIntegerHash(a.id));
    client.awareness.set(a.id, {
      id: a.id,
      sheetId: a.sheetId,
      shapeIds: a.shapeIds,
      color,
    });
  }
  awarenessCallback.dispatch();
}
