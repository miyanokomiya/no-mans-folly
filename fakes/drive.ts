import { randomUUID } from "node:crypto";

export const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
/** Google Drive accepts this as the ID of the top folder. */
export const ROOT_ID = "root";

export interface FakeRequest {
  method: string;
  url: string;
  headers: Record<string, string | undefined>;
  body?: Buffer | null;
}

export interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

export interface FakeDriveFile {
  id: string;
  name: string;
  mimeType: string;
  parentId: string;
  content: Buffer;
  modifiedAt: number;
  trashed?: boolean;
}

/** "list" and "read" don't change anything, and others do. "name" is undefined when it's "list". */
export type FakeDriveOperation = { type: "list" | "read" | "create" | "update" | "trash"; name?: string };

class DriveError extends Error {
  status: number;
  reason: string;
  constructor(status: number, reason: string, message: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/**
 * Google Drive in memory. This covers only the part of Drive API v3 that the app uses.
 * Requests using anything else get 400, so that a difference from the actual one is noticed rather than ignored.
 */
export function newFakeDrive() {
  let files = new Map<string, FakeDriveFile>();
  const tokens = new Set<string>();
  let lastModifiedAt = 0;

  // Files modified at the same time couldn't be sorted.
  function getModifiedAt(): number {
    lastModifiedAt = Math.max(Date.now(), lastModifiedAt + 1);
    return lastModifiedAt;
  }

  function addFile({
    name,
    mimeType,
    parentId,
    content = Buffer.alloc(0),
  }: Pick<FakeDriveFile, "name" | "mimeType" | "parentId"> & { content?: Buffer }): FakeDriveFile {
    const added = { name, mimeType, parentId, content, id: randomUUID(), modifiedAt: getModifiedAt() };
    files.set(added.id, added);
    return added;
  }

  function addFolder(name: string, parentId = ROOT_ID): FakeDriveFile {
    return addFile({ name, parentId, mimeType: FOLDER_MIME_TYPE });
  }

  /** Files in the trash are omitted. Modified ones come first. The actual one doesn't guarantee any order. */
  function getChildren(parentId: string): FakeDriveFile[] {
    return [...files.values()]
      .filter((f) => f.parentId === parentId && !f.trashed)
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  function copyFolder(id: string, name: string): FakeDriveFile {
    const src = files.get(id);
    if (!src) throw new Error(`No folder: ${id}`);

    const folder = addFolder(name, src.parentId);
    const copyChildren = (from: string, to: string) => {
      for (const child of getChildren(from).reverse()) {
        const copied = addFile({ ...child, parentId: to });
        copyChildren(child.id, copied.id);
      }
    };
    copyChildren(id, folder.id);
    return folder;
  }

  function deleteFile(id: string) {
    getChildren(id).forEach((f) => deleteFile(f.id));
    files.delete(id);
  }

  function issueToken(): string {
    const token = `fake-token-${randomUUID()}`;
    tokens.add(token);
    return token;
  }

  function getFile(id: string): FakeDriveFile {
    const file = files.get(id);
    if (!file) throw new DriveError(404, "notFound", `File not found: ${id}.`);
    return file;
  }

  function authorize(headers: FakeRequest["headers"]) {
    const token = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token || !tokens.has(token)) throw new DriveError(401, "authError", "Invalid Credentials");
  }

  function operate(operation: FakeDriveOperation) {
    const status = drive.failure?.(operation);
    if (status) throw new DriveError(status, "fake", `Failed on purpose: ${operation.type} ${operation.name ?? ""}`);
  }

  function handleList(params: URLSearchParams): FakeResponse {
    assertParams(params, ["q", "pageSize", "pageToken", "key"]);
    operate({ type: "list" });
    const query = parseQuery(params.get("q") ?? "");
    if (query.parentId !== ROOT_ID) getFile(query.parentId);
    const pageSize = Number(params.get("pageSize") ?? 100);
    if (!(pageSize >= 1 && pageSize <= 1000)) throw badRequest("Invalid value for pageSize.");
    const start = Number(params.get("pageToken") ?? 0);
    const found = getChildren(query.parentId).filter((f) => !query.mimeType || f.mimeType === query.mimeType);
    const end = start + pageSize;
    return toJson({
      ...(end < found.length ? { nextPageToken: `${end}` } : undefined),
      kind: "drive#fileList",
      incompleteSearch: false,
      files: found.slice(start, end).map(toResource),
    });
  }

  function handleRead(id: string, params: URLSearchParams): FakeResponse {
    assertParams(params, ["alt", "key"]);
    const file = getFile(id);
    operate({ type: "read", name: file.name });
    if (params.get("alt") !== "media") return toJson(toResource(file));
    if (file.mimeType === FOLDER_MIME_TYPE) {
      throw new DriveError(403, "fileNotDownloadable", "Only files with binary content can be downloaded.");
    }
    return { status: 200, headers: { "content-type": file.mimeType }, body: file.content };
  }

  function handleUpload(request: FakeRequest, params: URLSearchParams, id?: string): FakeResponse {
    assertParams(params, ["uploadType", "key"]);
    if (params.get("uploadType") !== "multipart") throw badRequest("Only multipart is supported.");
    const { metadata, mimeType, content } = parseMultipart(request);

    if (id) {
      const file = getFile(id);
      operate({ type: "update", name: file.name });
      if (metadata.parents) {
        throw new DriveError(403, "fieldNotWritable", "The parents field is not directly writable in update requests.");
      }
      const updated = {
        ...file,
        name: metadata.name ?? file.name,
        mimeType: metadata.mimeType ?? mimeType ?? file.mimeType,
        content: content ?? file.content,
        modifiedAt: getModifiedAt(),
      };
      files.set(id, updated);
      return toJson(toResource(updated));
    }

    operate({ type: "create", name: metadata.name });
    const parentId = metadata.parents?.[0] ?? ROOT_ID;
    if (parentId !== ROOT_ID) getFile(parentId);
    const added = addFile({
      name: metadata.name ?? "Untitled",
      mimeType: metadata.mimeType ?? mimeType ?? "application/octet-stream",
      parentId,
      content,
    });
    return toJson(toResource(added));
  }

  function handleTrash({ body }: FakeRequest, id: string, params: URLSearchParams): FakeResponse {
    assertParams(params, ["key"]);
    if (body?.toString() !== JSON.stringify({ trashed: true })) throw badRequest("Only trashing is supported.");
    const file = getFile(id);
    operate({ type: "trash", name: file.name });
    const trashed = { ...file, trashed: true };
    files.set(id, trashed);
    return toJson(toResource(trashed));
  }

  /** Handles requests to "https://www.googleapis.com". */
  async function handle(request: FakeRequest): Promise<FakeResponse> {
    if (drive.latency > 0) await new Promise((resolve) => setTimeout(resolve, drive.latency));

    try {
      authorize(request.headers);
      const { pathname, searchParams } = new URL(request.url);
      const [, upload, id] = pathname.match(/^(\/upload)?\/drive\/v3\/files(?:\/([^/]+))?$/) ?? [];
      const key = `${request.method}${upload ? " upload" : ""}${id ? " id" : ""}`;
      switch (key) {
        case "GET":
          return handleList(searchParams);
        case "GET id":
          return handleRead(id, searchParams);
        case "POST upload":
          return handleUpload(request, searchParams);
        case "PATCH id":
          return handleTrash(request, id, searchParams);
        case "PATCH upload id":
          return handleUpload(request, searchParams, id);
        default:
          throw badRequest(`Not supported by the fake: ${request.method} ${pathname}`);
      }
    } catch (e) {
      if (!(e instanceof DriveError)) throw e;
      const { status: code, message, reason } = e;
      return toJson({ error: { code, message, errors: [{ message, domain: "global", reason }] } }, code);
    }
  }

  const drive = {
    /** Milliseconds each request takes. */
    latency: 0,
    /** Returns the status of the error when the operation should fail. */
    failure: undefined as ((operation: FakeDriveOperation) => number | undefined) | undefined,

    handle,
    issueToken,
    /** Makes requests using these tokens get 401. All tokens expire by default. */
    expireTokens(targets = [...tokens]) {
      targets.forEach((token) => tokens.delete(token));
    },

    addFile,
    addFolder,
    copyFolder,
    deleteFile,
    getChildren,
    getTrash: () => [...files.values()].filter((f) => f.trashed),
    clear() {
      files = new Map();
    },
  };
  return drive;
}
export type FakeDrive = ReturnType<typeof newFakeDrive>;

function toResource({ id, name, mimeType }: FakeDriveFile) {
  return { kind: "drive#file", id, name, mimeType };
}

export function toJson(data: unknown, status = 200): FakeResponse {
  return { status, headers: { "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify(data) };
}

function badRequest(message: string) {
  return new DriveError(400, "invalid", message);
}

function assertParams(params: URLSearchParams, supported: string[]) {
  const unknown = [...params.keys()].filter((key) => !supported.includes(key));
  if (unknown.length > 0) throw badRequest(`Not supported by the fake: ${unknown.join(", ")}`);
}

function parseQuery(q: string): { parentId: string; mimeType?: string } {
  let parentId: string | undefined;
  let mimeType: string | undefined;
  for (const term of q.split(" and ").map((s) => s.trim())) {
    const parent = term.match(/^'([^']+)' in parents$/);
    const mime = term.match(/^mimeType ?= ?'([^']+)'$/);
    if (parent) parentId = parent[1];
    else if (mime) mimeType = mime[1];
    // Files in the trash are always omitted.
    else if (!/^trashed ?= ?false$/.test(term)) throw badRequest(`Not supported by the fake: ${term}`);
  }
  if (!parentId) throw badRequest("Not supported by the fake: query without a parent");
  return { parentId, mimeType };
}

interface FileMetadata {
  name?: string;
  mimeType?: string;
  parents?: string[];
}

function parseMultipart({ headers, body }: FakeRequest): {
  metadata: FileMetadata;
  mimeType?: string;
  content?: Buffer;
} {
  const boundary = headers["content-type"]?.match(/^multipart\/related;.*boundary="?([^";]+)"?/)?.[1];
  if (!boundary || !body) throw badRequest("Malformed multipart body.");

  // "latin1" keeps every byte as it is.
  const parts = `\r\n${body.toString("latin1")}`.split(`\r\n--${boundary}`).slice(1);
  if (!parts.pop()?.startsWith("--")) throw badRequest("Missing end boundary in multipart body.");

  const [metadataPart, contentPart] = parts.map((part) => {
    const index = part.indexOf("\r\n\r\n");
    if (index < 0) throw badRequest("Malformed multipart body.");
    const header = part.slice(0, index);
    const getHeader = (name: string) => header.match(new RegExp(`^${name}: *(.+)$`, "im"))?.[1].trim();
    const encoding = getHeader("Content-Transfer-Encoding") === "base64" ? "base64" : "latin1";
    return { mimeType: getHeader("Content-Type"), content: Buffer.from(part.slice(index + 4), encoding) };
  });
  if (!metadataPart) throw badRequest("Malformed multipart body.");

  try {
    return { metadata: JSON.parse(metadataPart.content.toString("utf8")), ...contentPart };
  } catch {
    throw badRequest("Malformed metadata.");
  }
}
