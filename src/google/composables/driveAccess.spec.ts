import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newDriveAccess } from "./driveAccess";
import { ASSET_DIRECTORY_NAME, DIAGRAM_FILE_NAME, getSheetFileName } from "../../utils/fileAccess";
import { stringToUint8Array } from "../../utils/yjs";
import { fetchGoogleAuthToken } from "../utils/auth";

vi.mock("../utils/auth", () => ({ fetchGoogleAuthToken: vi.fn() }));

type Page = { files: { id: string; name: string }[]; nextPageToken?: string };

const assetFolder = { id: "asset_folder", name: ASSET_DIRECTORY_NAME };

describe("newDriveAccess", () => {
  const request = vi.fn();
  const setToken = vi.fn();
  const fetchMock = vi.fn();

  /**
   * "pages" are keyed by folder id, then by page token. The token of the first page is "".
   */
  function mockPages(pages: Record<string, Record<string, Page>>) {
    request.mockImplementation(async ({ path, method = "GET" }: { path: string; method?: string }) => {
      if (method !== "GET") return { status: 200, result: { id: "created", name: "created" } };

      const params = new URL(path).searchParams;
      const folderId = params.get("q")!.match(/^'(.+)' in parents and trashed=false$/)![1];
      return { status: 200, result: pages[folderId][params.get("pageToken") ?? ""] };
    });
  }

  function getWriteRequests() {
    return request.mock.calls.filter(([arg]) => arg.method && arg.method !== "GET");
  }

  beforeEach(() => {
    vi.stubGlobal("gapi", {
      load: (_: string, fn: () => void) => fn(),
      client: { init: async () => {}, setToken, request },
    });
    vi.stubGlobal("fetch", fetchMock);
    // The test environment doesn't support Web Locks API.
    vi.stubGlobal("navigator", { locks: { request: (_: string, fn: () => Promise<unknown>) => fn() } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  describe("deleteSheetFile", () => {
    const name = getSheetFileName("s1");
    const files = [assetFolder, { id: "f1", name }, { id: "f2", name }, { id: "f3", name: getSheetFileName("s2") }];
    const pages = { root: { "": { files } }, asset_folder: { "": { files: [] } } };

    test("should move all files of the sheet to the trash, and regard them as missing", async () => {
      mockPages(pages);
      const target = newDriveAccess({ folderId: "root", token: "token" });
      await target.openDirectory();
      await target.deleteSheetFile("s1");
      expect(getWriteRequests().map(([arg]) => [arg.method, arg.path, arg.body])).toEqual([
        ["PATCH", "/drive/v3/files/f1", '{"trashed":true}'],
        ["PATCH", "/drive/v3/files/f2", '{"trashed":true}'],
      ]);

      await target.openSheet("s1", new Y.Doc());
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("should throw when any of them can't be moved, unless it's already missing", async () => {
      mockPages(pages);
      const target = newDriveAccess({ folderId: "root", token: "token" });
      await target.openDirectory();
      const respond = request.getMockImplementation()!;
      const mockStatus = (status: number) =>
        request.mockImplementation(async (arg) => {
          if (arg.path.endsWith("/f1")) throw { status };
          return respond(arg);
        });
      mockStatus(403);
      await expect(target.deleteSheetFile("s1")).rejects.toEqual({ status: 403 });
      expect(getWriteRequests().at(-1)![0].path, "others are still moved").toBe("/drive/v3/files/f2");
      mockStatus(404);
      await target.deleteSheetFile("s1");
    });
  });

  describe("openDirectory", () => {
    test("should load files in all pages of the folder", async () => {
      const srcDoc = new Y.Doc();
      srcDoc.getMap("test").set("a", 1);
      fetchMock.mockImplementation(async () => new Response(Y.encodeStateAsUpdate(srcDoc) as Uint8Array<ArrayBuffer>));
      mockPages({
        root: {
          "": { files: [{ id: "f1", name: getSheetFileName("s1") }], nextPageToken: "p/2+=&" },
          "p/2+=&": { files: [{ id: "f2", name: DIAGRAM_FILE_NAME }], nextPageToken: "p3" },
          p3: { files: [{ id: "f3", name: getSheetFileName("s3") }, assetFolder] },
        },
        asset_folder: { "": { files: [] } },
      });
      const target = newDriveAccess({ folderId: "root", token: "token" });

      const diagramDoc = new Y.Doc();
      expect(await target.openDiagram(diagramDoc)).toBe(true);
      expect(diagramDoc.getMap("test").get("a")).toBe(1);

      const sheetDoc = new Y.Doc();
      expect(await target.openSheet("s3", sheetDoc)).toBe(true);
      expect(sheetDoc.getMap("test").get("a")).toBe(1);
      expect(fetchMock.mock.lastCall?.[0]).toContain("/files/f3?");

      expect(getWriteRequests(), "neither the diagram nor the asset folder is created again").toHaveLength(0);

      await target.overwriteSheetDoc("s3", sheetDoc);
      expect(getWriteRequests()).toHaveLength(1);
      expect(getWriteRequests()[0][0]).toMatchObject({ method: "PATCH", path: "/upload/drive/v3/files/f3" });
    });

    test("should load files in all pages of the asset folder", async () => {
      mockPages({
        root: { "": { files: [assetFolder] } },
        asset_folder: {
          "": { files: [{ id: "a1", name: "a.png" }], nextPageToken: "p2" },
          p2: { files: [{ id: "a2", name: "b.png" }] },
        },
      });
      const target = newDriveAccess({ folderId: "root", token: "token" });
      expect(await target.getAssetFileNameList()).toEqual(["a.png", "b.png"]);
    });

    test("should throw and create nothing when a page fails to load", async () => {
      request.mockResolvedValueOnce({ status: 200, result: { files: [], nextPageToken: "p2" } });
      request.mockRejectedValueOnce({ status: 500 });
      const target = newDriveAccess({ folderId: "root", token: "token" });
      await expect(target.openDiagram(new Y.Doc())).rejects.toEqual({ status: 500 });
      expect(target.hasHandle()).toBe(false);
      expect(getWriteRequests()).toHaveLength(0);
    });

    test("should keep the content of files that others add to the folder", async () => {
      const getContent = (key: string) => {
        const doc = new Y.Doc();
        doc.getMap("test").set(key, 1);
        return Y.encodeStateAsUpdate(doc) as Uint8Array<ArrayBuffer>;
      };
      fetchMock.mockImplementation(async (url: string) => new Response(getContent(url.includes("/f1?") ? "f1" : "f2")));
      const name = getSheetFileName("s1");
      const pages = { root: { "": { files: [assetFolder] } }, asset_folder: { "": { files: [] } } };
      mockPages(pages);
      const target = newDriveAccess({ folderId: "root", token: "token" });
      await target.openDirectory();
      const requestCount = request.mock.calls.length;
      await target.openSheet("s1", new Y.Doc());
      expect(request, "the list is still fresh").toHaveBeenCalledTimes(requestCount);

      // Others have added the same file twice.
      const files = [
        { id: "f1", name },
        { id: "f2", name },
      ];
      mockPages({ ...pages, root: { "": { files: [assetFolder, ...files] } } });
      const doc = new Y.Doc();
      doc.getMap("test").set("mine", 1);
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10000);
      expect(await target.overwriteSheetDoc("s1", doc)).toBe(true);
      vi.mocked(Date.now).mockRestore();

      const writes = getWriteRequests().map(([arg]) => arg);
      expect(writes.map((arg) => [arg.method, arg.path])).toEqual([
        ["PATCH", "/upload/drive/v3/files/f1"],
        ["PATCH", "/upload/drive/v3/files/f2"],
      ]);
      for (const { body } of writes) {
        const saved = new Y.Doc();
        const base64 = body.match(/base64\r\n\r\n(.+)\r\n/)[1];
        Y.applyUpdate(saved, stringToUint8Array(base64));
        expect(saved.getMap("test").toJSON()).toEqual({ f1: 1, f2: 1, mine: 1 });
      }

      const loaded = new Y.Doc();
      await target.openSheet("s1", loaded);
      expect(loaded.getMap("test").toJSON()).toEqual({ f1: 1, f2: 1 });
    });

    test("should merge files that it has listed but never read", async () => {
      const other = new Y.Doc();
      other.getMap("test").set("other", 1);
      fetchMock.mockImplementation(async () => new Response(Y.encodeStateAsUpdate(other) as Uint8Array<ArrayBuffer>));
      mockPages({
        root: { "": { files: [assetFolder, { id: "f1", name: getSheetFileName("s1") }] } },
        asset_folder: { "": { files: [] } },
      });
      const target = newDriveAccess({ folderId: "root", token: "token" });
      await target.openDirectory();
      const doc = new Y.Doc();
      doc.getMap("test").set("mine", 1);
      await target.overwriteSheetDoc("s1", doc);
      await target.overwriteSheetDoc("s1", doc);
      const saved = getWriteRequests().map(([{ body }]) => {
        const ret = new Y.Doc();
        Y.applyUpdate(ret, stringToUint8Array(body.match(/base64\r\n\r\n(.+)\r\n/)[1]));
        return ret.getMap("test").toJSON();
      });
      // It's overwritten after its content has been read.
      expect(saved).toEqual([{ other: 1, mine: 1 }, { mine: 1 }]);
    });

    test("should replace all files having the same name when it's requested", async () => {
      const name = getSheetFileName("s1");
      const getPages = (...ids: string[]) => ({
        root: { "": { files: [assetFolder, ...ids.map((id) => ({ id, name }))] } },
        asset_folder: { "": { files: [] } },
      });
      mockPages(getPages("f1"));
      const target = newDriveAccess({ folderId: "root", token: "token" });
      await target.openDirectory();
      // Someone else has added the other one.
      mockPages(getPages("f1", "f2"));
      expect(await target.overwriteSheetDoc("s1", new Y.Doc(), true)).toBe(true);
      expect(getWriteRequests().map(([arg]) => arg.path)).toEqual([
        "/upload/drive/v3/files/f1",
        "/upload/drive/v3/files/f2",
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("should request the same page again when the token expires halfway", async () => {
      vi.mocked(fetchGoogleAuthToken).mockResolvedValue([200, "new_token"]);
      request.mockResolvedValueOnce({ status: 200, result: { files: [], nextPageToken: "p2" } });
      request.mockRejectedValueOnce({ status: 401 });
      request.mockResolvedValueOnce({ status: 200, result: { files: [assetFolder] } });
      request.mockResolvedValueOnce({ status: 200, result: { files: [] } });
      const target = newDriveAccess({ folderId: "root", token: "token" });
      expect(await target.openDirectory()).toBe(true);
      expect(setToken).toHaveBeenLastCalledWith({ access_token: "new_token" });
      expect(request.mock.calls[2][0].path).toContain("pageToken=p2");
      expect(request.mock.calls[2][0].path).toBe(request.mock.calls[1][0].path);
      expect(getWriteRequests()).toHaveLength(0);
    });
  });
});
