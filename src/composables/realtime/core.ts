import * as Y from "yjs";
import { IRectangle } from "okageo";
import { AssetAPI } from "../assetAPI";
import { Color, Size } from "../../models";
import { DocOutput } from "../../models/document";

type RTData = {
  sender?: string; // Set by the server
  author?: string; // Original sender who initiates the consequent messages
};

type RTUpdateData = RTData & {
  type:
    | "diagram-sync-req"
    | "diagram-sync-res"
    | "diagram-open"
    | "diagram-update"
    | "sheet-sync-req"
    | "sheet-sync-res"
    | "sheet-update";
  id: string; // ID of either the diagram or the sheet
  update?: string; // Encoded Uint8Array
  awareness?: {
    id: string;
    sheetId?: string;
    shapeIds?: string[];
  }[]; // Sent by the host to new user with "diagram-sync-res" or "diagram-open"
};

type RTAssetData = RTData & {
  type: "asset-req" | "asset-res";
  id: string;
  asset?: string;
  fileType?: string;
};

type RTInitialData = {
  type: "initial";
  id: string;
};

type RTRoomData = {
  type: "room";
  count: number;
};

type RTConnectionData = {
  type: "connection";
  canHost: boolean;
};

type RTAwareness = RTData & {
  type: "awareness";
  sheetId?: string;
  shapeIds?: string[];
  closed?: boolean;
};

type RTPing = {
  type: "ping";
};

/**
 * Only for the local MCP server. The app has to render SVG since it requires browser's functionalities.
 */
type RTLocalMcpSvgRequest = {
  type: "local-mcp-svg-req";
  id: string; // ID of the request
  sheetId: string;
  shapeIds?: string[]; // All shapes in the sheet are the targets when it's undefined
};

type RTLocalMcpSvgResponse = {
  type: "local-mcp-svg-res";
  id: string; // ID of the request
  svg?: string;
  error?: string;
};

/**
 * Rendered image of a part of a sheet.
 */
export type SheetPreview = {
  data: string; // base64
  mimeType: string;
  area: IRectangle;
  scale: number; // Pixels in the image per unit of the sheet
  size: Size;
  note?: string; // What differs from the actual sheet
};

type RTLocalMcpPreviewRequest = {
  type: "local-mcp-preview-req";
  id: string; // ID of the request
  sheetId: string;
  // The whole sheet is the target when both of them are undefined
  shapeIds?: string[];
  area?: IRectangle;
};

type RTLocalMcpPreviewResponse = {
  type: "local-mcp-preview-res";
  id: string; // ID of the request
  preview?: SheetPreview;
  error?: string;
};

type RTLocalMcpTextSizeRequest = {
  type: "local-mcp-text-size-req";
  id: string; // ID of the request
  doc: DocOutput;
  maxWidth: number;
};

type RTLocalMcpTextSizeResponse = {
  type: "local-mcp-text-size-res";
  id: string; // ID of the request
  size?: Size;
  error?: string;
};

/** Old apps ignore these. Old servers never send them, and expect the new sheet to be opened. */
export type AddSheetOption = {
  /** The new sheet is added next to this one, or the open one by default. */
  nextTo?: string;
  /** Set true to keep the current sheet open. */
  background?: boolean;
};

/**
 * The app has to edit sheets by itself, since diagram updates from others aren't always saved by it.
 */
type RTLocalMcpSheetRequest = {
  type: "local-mcp-sheet-req";
  id: string; // ID of the request
} & (
  | ({ action: "add"; name: string } & AddSheetOption)
  | { action: "rename"; sheetId: string; name: string }
  | { action: "open"; sheetId: string }
  | { action: "update"; sheetId: string; update: string } // Only for sheets that aren't open. Old apps don't have this
);

type RTLocalMcpSheetResponse = {
  type: "local-mcp-sheet-res";
  id: string; // ID of the request
  sheetId?: string; // ID of the target
  saved?: boolean; // Only for "update"
  error?: string;
};

export type RTMessageData =
  | RTLocalMcpSheetRequest
  | RTLocalMcpSheetResponse
  | RTLocalMcpSvgRequest
  | RTLocalMcpSvgResponse
  | RTLocalMcpPreviewRequest
  | RTLocalMcpPreviewResponse
  | RTLocalMcpTextSizeRequest
  | RTLocalMcpTextSizeResponse
  | RTPing
  | RTAwareness
  | RTUpdateData
  | RTRoomData
  | RTConnectionData
  | RTInitialData
  | RTAssetData;

export type RealtimeHandler = (props: {
  roomId: string;
  diagramDoc: Y.Doc;
  sheetDoc: Y.Doc;
  /** Set true when "sheetDoc" lacks its content because its file couldn't be loaded. */
  sheetLoadFailed?: boolean;
  loadSheet: (sheetId: string) => Promise<Y.Doc>;
  openDiagram: (diagramUpdate: Uint8Array) => Promise<void>;
  saveSheet: (sheetId: string, update: Uint8Array) => void;
  assetAPI: AssetAPI;
}) => { close: () => void };

export type UserAwareness = {
  id: string;
  color: Color;
  sheetId?: string;
  shapeIds?: string[];
};
