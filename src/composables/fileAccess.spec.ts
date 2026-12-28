import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newFileAccess } from "./fileAccess";
import { getSheetFileName } from "../utils/fileAccess";

describe("newFileAccess", () => {
  const getFileHandle = vi.fn();
  const removeEntry = vi.fn();
  const notFound = new DOMException("missing", "NotFoundError");

  beforeEach(() => {
    vi.stubGlobal("showDirectoryPicker", async () => ({ getFileHandle, removeEntry }));
    // The test environment doesn't support Web Locks API.
    vi.stubGlobal("navigator", { locks: { request: (_: string, fn: () => Promise<unknown>) => fn() } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  test("deleteSheetFile: should throw unless the file is deleted or missing", async () => {
    const target = newFileAccess();
    await expect(target.deleteSheetFile("a")).rejects.toThrow("No file handler");
    await target.openDirectory();
    await target.deleteSheetFile("a");
    expect(removeEntry.mock.calls).toEqual([[getSheetFileName("a")]]);

    removeEntry.mockRejectedValue(notFound);
    await target.deleteSheetFile("a");
    removeEntry.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    await expect(target.deleteSheetFile("a")).rejects.toThrow("denied");
  });
});
