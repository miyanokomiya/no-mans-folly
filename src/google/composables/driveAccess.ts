import * as Y from "yjs";
import { FileAccess, blobToBase64, getSheetFileName } from "../../utils/fileAccess";
import { GoogleDriveFile } from "../types";
import { ASSET_DIRECTORY_NAME, DIAGRAM_FILE_NAME } from "../../utils/fileAccess";
import { fetchGoogleAuthToken } from "../utils/auth";
import { encodeStateAsUpdateWithGC } from "../../utils/yjs";

const GOOGLE_API_URI = "https://www.googleapis.com/drive/v3";
// The list of files is regarded as the latest for this duration.
const LIST_LIFETIME = 5000;

interface Props {
  folderId: string;
  token: string;
}

export function newDriveAccess({ folderId, token }: Props): FileAccess {
  let files: GoogleDriveFile[] | undefined;
  let listedAt = 0;
  // Files whose content this has read or written. Others must not be overwritten without being merged.
  const knownContentIds = new Set<string>();
  let assetFiles: GoogleDriveFile[] | undefined;

  async function loadClient() {
    return new Promise<void>((resolve, reject) => {
      // Suppose "gapi" has been loaded.
      // => It's been loaded along with Google Drive Picker.
      gapi.load("client", async () => {
        try {
          await gapi.client.init({
            apiKey: process.env.GOOGLE_API_KEY,
            clientId: process.env.GOOGLE_CLIENT_ID,
          });
          gapi.client.setToken({ access_token: token });
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  async function requestWrapper<T>(requestFn: () => Promise<T>) {
    try {
      const res = await requestFn();
      return res;
    } catch (e: any) {
      if (e.status === 401) {
        const [, newToken] = await fetchGoogleAuthToken();
        if (newToken) {
          token = newToken;
          gapi.client.setToken({ access_token: newToken });
          const res = await requestFn();
          return res;
        } else {
          throw e;
        }
      } else {
        throw e;
      }
    }
  }

  async function loadDiagram() {
    await loadClient();
    files = await fetchFilesInFolder();
    listedAt = Date.now();

    const assetFolder = files.find((f) => f.name === ASSET_DIRECTORY_NAME);
    if (!assetFolder) {
      const res = await requestWrapper(async () => {
        const res = await createFolder(folderId, ASSET_DIRECTORY_NAME);
        return res;
      });
      if (res.status === 200) {
        const file = res.result as GoogleDriveFile;
        files ??= [];
        files.push(file);
      }
    } else {
      assetFiles = await fetchFilesInAssetFolder();
    }
  }

  async function fetchFilesInFolder(): Promise<GoogleDriveFile[]> {
    if (!token) return [];

    return fetchAllFilesInParent(folderId);
  }

  async function fetchFilesInAssetFolder(): Promise<GoogleDriveFile[]> {
    if (!token) return [];
    const file = files?.find((f) => f.name === ASSET_DIRECTORY_NAME);
    if (!file) return [];

    return fetchAllFilesInParent(file.id);
  }

  /**
   * Files that aren't in the returned list are regarded as missing, so that this has to follow all pages.
   * When any page fails to load, this throws an error rather than returning a partial list.
   */
  async function fetchAllFilesInParent(parentId: string): Promise<GoogleDriveFile[]> {
    const ret: GoogleDriveFile[] = [];
    let pageToken: string | undefined;

    do {
      const pageQuery = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
      const res = await requestWrapper(async () => {
        const res = await gapi.client.request({
          path: `${GOOGLE_API_URI}/files?q='${parentId}' in parents and trashed=false&pageSize=1000${pageQuery}`,
        });
        return res;
      });
      ret.push(...((res.result?.files ?? []) as GoogleDriveFile[]));
      pageToken = res.result?.nextPageToken;
    } while (pageToken);

    return ret;
  }

  async function getAssetFileNameList(): Promise<string[] | undefined> {
    if (!hasHandle()) {
      await openDirectory();
    }
    return assetFiles?.map((f) => f.name);
  }

  function hasHandle(): boolean {
    return !!files;
  }

  async function openDirectory(): Promise<true | undefined> {
    await loadDiagram();
    return true;
  }

  function getKnownDocFiles(name: string): GoogleDriveFile[] {
    return files?.filter((f) => f.name === name) ?? [];
  }

  /**
   * Others can add files to the same folder at any time, so that this checks the folder again before regarding the file as missing.
   * There can be multiple files having the same name, because Google Drive allows it and others may add the same one simultaneously.
   */
  async function findDocFiles(name: string): Promise<GoogleDriveFile[]> {
    const known = getKnownDocFiles(name);
    if (known.length > 0 || Date.now() - listedAt < LIST_LIFETIME) return known;

    await refreshFiles();
    return getKnownDocFiles(name);
  }

  async function refreshFiles() {
    const latest = await fetchFilesInFolder();
    listedAt = Date.now();
    const knownIds = new Set(files?.map((f) => f.id));
    files?.push(...latest.filter((f) => !knownIds.has(f.id)));
  }

  async function applyFiles(targets: GoogleDriveFile[], doc: Y.Doc) {
    for (const file of targets) {
      const blob = await getFile(file.id);
      const buffer = await blob.arrayBuffer();
      if (buffer.byteLength > 0) {
        Y.applyUpdate(doc, new Uint8Array(buffer));
      }
      knownContentIds.add(file.id);
    }
  }

  async function openDoc(id: string, doc: Y.Doc): Promise<true | undefined> {
    if (!hasHandle()) return;

    await applyFiles(await findDocFiles(id), doc);
    return true;
  }

  async function openDiagram(diagramDoc: Y.Doc): Promise<true | undefined> {
    await openDirectory();
    if (!hasHandle()) return;

    const file = files?.find((f) => f.name === DIAGRAM_FILE_NAME);
    if (!file) {
      return await overwriteDiagramDoc(diagramDoc);
    } else {
      return await openDoc(DIAGRAM_FILE_NAME, diagramDoc);
    }
  }

  async function reopenDiagram(diagramDoc: Y.Doc): Promise<true | undefined> {
    if (!hasHandle()) return;

    const targets = await findDocFiles(DIAGRAM_FILE_NAME);
    if (targets.length === 0) {
      return await overwriteDiagramDoc(diagramDoc);
    } else {
      return await openDoc(DIAGRAM_FILE_NAME, diagramDoc);
    }
  }

  async function openSheet(sheetId: string, sheetDoc: Y.Doc): Promise<true | undefined> {
    return openDoc(getSheetFileName(sheetId), sheetDoc);
  }

  async function overwriteDoc(id: string, doc: Y.Doc, replace = false): Promise<true | undefined> {
    return navigator.locks.request(`save-doc-${id}`, async () => {
      if (!hasHandle()) return;

      // Every file having the name has to be replaced, otherwise the old content would come back from the rest.
      if (replace) await refreshFiles();
      const targets = await findDocFiles(id);
      let update = encodeStateAsUpdateWithGC(doc);
      if (!replace && targets.some((f) => !knownContentIds.has(f.id))) {
        // Someone else has added the file. Its content has to be kept.
        const merged = new Y.Doc();
        await applyFiles(targets, merged);
        Y.applyUpdate(merged, Y.encodeStateAsUpdate(doc));
        update = encodeStateAsUpdateWithGC(merged);
        merged.destroy();
      }
      // This can be disconnected in the meantime.
      if (!hasHandle()) return;

      const name = id;
      const data = new Blob([update as unknown as ArrayBuffer]);

      const metadata = {
        name,
        mimeType: "application/octet-stream",
      };

      if (targets.length > 0) {
        // Keep all of them the same, so that anyone who knows only some of them can still get the latest content.
        for (const file of targets) {
          const res = await requestWrapper(async () => {
            const res = await patchFile(file.id, data, metadata);
            return res;
          });
          if (res.status !== 200) return;
          knownContentIds.add(file.id);
        }
        return true;
      } else {
        const res = await requestWrapper(async () => {
          const res = await postFile(data, { ...metadata, parents: [folderId] });
          return res;
        });
        if (res.status === 200) {
          const file = res.result as GoogleDriveFile;
          files?.push(file);
          knownContentIds.add(file.id);
          // Someone else may have added the same one simultaneously. It will be merged when this is saved next time.
          await refreshFiles().catch((e) => console.warn("Failed to refresh the list of files", e));
          return true;
        }
      }
    });
  }

  async function overwriteDiagramDoc(doc: Y.Doc): Promise<true | undefined> {
    return overwriteDoc(DIAGRAM_FILE_NAME, doc);
  }

  async function overwriteSheetDoc(sheetId: string, doc: Y.Doc, replace?: boolean): Promise<true | undefined> {
    return overwriteDoc(getSheetFileName(sheetId), doc, replace);
  }

  async function deleteSheetFile(sheetId: string): Promise<void> {
    const name = getSheetFileName(sheetId);
    return navigator.locks.request(`save-doc-${name}`, async () => {
      if (!hasHandle()) throw new Error(`No file handler: ${name}`);

      // Others may have added files having the same name.
      await refreshFiles();
      const errors: unknown[] = [];
      for (const file of getKnownDocFiles(name)) {
        try {
          await requestWrapper(() => trashFile(file.id));
        } catch (e: any) {
          // Someone else has already deleted it.
          if (e?.status !== 404) {
            errors.push(e);
            continue;
          }
        }
        files = files?.filter((f) => f.id !== file.id);
      }
      if (errors.length > 0) throw errors[0];
    });
  }

  async function mergeDoc(name: string, doc: Y.Doc): Promise<void> {
    if (!hasHandle()) throw new Error(`No file handler: ${name}`);

    const res0 = await openDoc(name, doc);
    if (!res0) throw new Error(`Failed to open file: ${name}`);

    const res1 = await overwriteDoc(name, doc);
    if (!res1) throw new Error(`Failed to save file: ${name}`);
  }

  async function saveAsset(assetId: string, blob: Blob | File): Promise<void> {
    return navigator.locks.request(`save-asset-${assetId}`, async () => {
      if (!hasHandle()) return;

      const assetFolder = files?.find((f) => f.name === ASSET_DIRECTORY_NAME);
      if (!assetFolder) return;

      const name = assetId;
      const data = blob;

      const current = assetFiles?.find((f) => f.name === name);
      if (current) {
        const metadata = {
          name,
          mimeType: blob.type,
        };

        await requestWrapper(async () => {
          const res = await patchFile(current.id, data, metadata);
          return res;
        });
      } else {
        const metadata = {
          name,
          mimeType: blob.type,
          parents: [assetFolder.id],
        };

        const res = await requestWrapper(async () => {
          const res = await postFile(data, metadata);
          return res;
        });
        if (res.status === 200) {
          const file = res.result as GoogleDriveFile;
          assetFiles ??= [];
          assetFiles.push(file);
        }
      }
    });
  }

  async function loadAsset(assetId: string): Promise<File | undefined> {
    if (!hasHandle()) return;

    const file = assetFiles?.find((f) => f.name === assetId);
    if (!file) return;

    const blob = await getFile(file.id);
    return new File([blob], assetId, { type: blob.type });
  }

  /**
   * This instance can't be reused after disconnected.
   */
  async function disconnect() {
    files = undefined;
    folderId = "";
    token = "";
  }

  async function getFile(fileId: string): Promise<Blob> {
    const res = await requestWrapper(async () => {
      // "gapi.client.request" isn't good at dealing with blob.
      // => It returns blob as string in body.
      const res = await fetch(`${GOOGLE_API_URI}/files/${fileId}?alt=media&key=${process.env.GOOGLE_API_KEY}`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      // Unlike "gapi", "fetch" doesn't throw. The body of the error must not be regarded as the content of the file.
      if (!res.ok) {
        throw Object.assign(new Error(`Failed to load file: ${res.status}`), { status: res.status });
      }

      return res;
    });

    return await res.blob();
  }

  return {
    name: "goggle-drive",
    isRemote: true,
    hasHandle,
    openDirectory,
    openDiagram,
    reopenDiagram,
    openSheet,

    overwriteDiagramDoc,
    overwriteSheetDoc,
    deleteSheetFile,

    saveAsset,
    loadAsset,

    openDoc,
    getAssetFileNameList,
    mergeDoc,

    disconnect,
  };
}

async function postFile(data: Blob, metadata: { [key: string]: any }) {
  const { body, headers } = await getMultipartRequest(data, metadata);
  return gapi.client.request({
    path: "/upload/drive/v3/files",
    method: "POST",
    params: { uploadType: "multipart" },
    headers,
    body,
  });
}

async function patchFile(googleFileId: string, data: Blob, metadata: { [key: string]: any }) {
  const { body, headers } = await getMultipartRequest(data, metadata);
  return gapi.client.request({
    path: `/upload/drive/v3/files/${googleFileId}`,
    method: "PATCH",
    params: { uploadType: "multipart" },
    headers,
    body,
  });
}

/** Files in the trash can be restored by the user. Only their owners can move them there. */
async function trashFile(googleFileId: string) {
  return gapi.client.request({
    path: `/drive/v3/files/${googleFileId}`,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trashed: true }),
  });
}

async function getMultipartRequest(data: Blob, metadata: { [key: string]: any }) {
  // Google Drive never recognizes "metadata" when the reqeust takes place with "FormData".
  const base64 = await blobToBase64(data);
  const { boundary, delimiter, close_delim } = getMultipartItems();
  const contentType = metadata.mimeType ?? "application/octet-stream";
  return {
    body:
      delimiter +
      "Content-Type: application/json\r\n\r\n" +
      JSON.stringify(metadata) +
      delimiter +
      "Content-Type: " +
      contentType +
      "\r\n" +
      "Content-Transfer-Encoding: base64" +
      "\r\n\r\n" +
      base64 +
      close_delim,
    headers: {
      "Content-Type": 'multipart/related; boundary="' + boundary + '"',
    },
  };
}

async function createFolder(parentFolderId: string, folderName: string) {
  const { boundary, delimiter, close_delim } = getMultipartItems();
  const metadata = {
    name: folderName,
    mimeType: "application/vnd.google-apps.folder",
    parents: [parentFolderId],
  };
  const multipartRequestBody =
    delimiter + "Content-Type: application/json\r\n\r\n" + JSON.stringify(metadata) + close_delim;

  return gapi.client.request({
    path: "/upload/drive/v3/files",
    method: "POST",
    params: { uploadType: "multipart" },
    headers: {
      "Content-Type": 'multipart/related; boundary="' + boundary + '"',
    },
    body: multipartRequestBody,
  });
}

function getMultipartItems() {
  const boundary = "-------314159265358979323846";
  const delimiter = "\r\n--" + boundary + "\r\n";
  const close_delim = "\r\n--" + boundary + "--";
  return { boundary, delimiter, close_delim };
}
