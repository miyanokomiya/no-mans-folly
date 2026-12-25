import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newDriveAccess } from "./driveAccess";
import { ASSET_DIRECTORY_NAME, getSheetFileName } from "../../utils/fileAccess";

beforeEach(() => {
  const files = [
    { id: "sheet_file", name: getSheetFileName("a") },
    { id: "assets", name: ASSET_DIRECTORY_NAME },
  ];
  vi.stubGlobal("gapi", {
    load: (_: string, fn: () => void) => fn(),
    client: { init: async () => {}, setToken: vi.fn(), request: async () => ({ status: 200, result: { files } }) },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup(fetchMock: (url: string, init?: RequestInit) => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(fetchMock));
  const access = newDriveAccess({ folderId: "folder", token: "old" });
  await access.openDirectory();
  return access;
}

function getContent() {
  const doc = new Y.Doc();
  doc.getMap("m").set("a", 1);
  return Y.encodeStateAsUpdate(doc) as unknown as ArrayBuffer;
}

describe("newDriveAccess: reading files", () => {
  test.each([
    ["with a body", "{}"],
    ["with no body", undefined],
  ])("should throw when the request fails %s", async (_, body) => {
    const access = await setup(async () => new Response(body, { status: 500 }));
    await expect(access.openSheet("a", new Y.Doc())).rejects.toMatchObject({ status: 500 });
  });

  test("should regard the sheet having no file as new one", async () => {
    const access = await setup(async () => new Response(undefined, { status: 500 }));
    await expect(access.openSheet("new", new Y.Doc())).resolves.toBe(true);
  });

  test("should read the file with new token when the old one has expired", async () => {
    const access = await setup(async (url, init) => {
      if (url.includes("api/google/token")) return new Response(JSON.stringify({ token: "new" }));
      const authorized = (init?.headers as Record<string, string>).Authorization === "Bearer new";
      return authorized ? new Response(getContent()) : new Response("{}", { status: 401 });
    });
    const doc = new Y.Doc();
    await access.openSheet("a", doc);
    expect(doc.getMap("m").toJSON()).toEqual({ a: 1 });
  });
});
