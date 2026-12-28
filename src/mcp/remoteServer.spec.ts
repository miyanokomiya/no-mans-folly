import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newMemoryAssetAPI } from "../composables/assetAPI";
import { LOCAL_MCP_UPDATE_ORIGIN } from "../composables/realtime/localMcp";
import type { RTMessageData } from "../composables/realtime/core";
import { newShapeStore } from "../stores/shapes";
import { newSheetStore } from "../stores/sheets";
import { newIconLibrary } from "./iconLibrary";
import { newRemoteMcpServer } from "./remoteServer";

async function setup() {
  const diagramDoc = new Y.Doc();
  const sheetStore = newSheetStore({ ydoc: diagramDoc });
  sheetStore.addEntity({ id: "s", findex: "a", name: "Sheet 1" });
  sheetStore.addEntity({ id: "t", findex: "b", name: "Sheet 2" });
  const sheetDoc = new Y.Doc();
  sheetDoc.meta = { sheetId: "s" };

  const state = { canEdit: true, blocked: false, diagramDoc, sheetDoc, ready: true, loadFailed: false };
  const assetAPI = newMemoryAssetAPI();
  const abort = new AbortController();
  // This one isn't open.
  const otherDoc = new Y.Doc();
  const loadSheet = vi.fn(async () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(otherDoc));
    return doc;
  });
  const updateUnopenedSheet = vi.fn(async (_: string, update: Uint8Array, assertAllowed?: () => void) => {
    await Promise.resolve();
    assertAllowed?.();
    Y.applyUpdate(otherDoc, update);
    return { saved: true };
  });
  const requestApp = vi.fn(async (data: RTMessageData): Promise<RTMessageData> => {
    if (data.type === "local-mcp-text-size-req") {
      return { type: "local-mcp-text-size-res", id: data.id, size: { width: 20, height: 17 } };
    }
    if (data.type === "local-mcp-sheet-req" && data.action === "open") {
      return { type: "local-mcp-sheet-res", id: data.id, sheetId: data.sheetId };
    }
    if (data.type === "local-mcp-sheet-req" && data.action === "add") {
      sheetStore.addEntity({ id: "new", findex: "c", name: data.name });
      return { type: "local-mcp-sheet-res", id: data.id, sheetId: "new" };
    }
    return { type: "local-mcp-preview-res", id: "1", error: "Failed" };
  });
  const server = await newRemoteMcpServer({
    getTarget: () => ({
      diagramDoc: state.diagramDoc,
      sheetDoc: state.sheetDoc,
      ready: state.ready,
      loadFailed: state.loadFailed,
      loadSheet,
      updateUnopenedSheet,
      markSheetAsNew: () => {},
      assetAPI,
    }),
    requestApp,
    canEdit: () => state.canEdit,
    isBlocked: () => state.blocked,
    signal: abort.signal,
    icons: newIconLibrary({
      fetch: async (url) => {
        if (`${url}`.endsWith("aws/index.json"))
          return Response.json({ "Arch_AWS-Lambda_64.svg": "sabcdefghijkl.svg" });
        if (`${url}`.endsWith(".json")) return Response.json({});
        return new Response("<svg></svg>");
      },
    }),
  });

  async function call(name: string, args: unknown = {}) {
    const { content, isError } = await server.callTool(name, args);
    const { text } = content.at(-1) as { text: string };
    return isError ? { error: text } : JSON.parse(text);
  }
  const getShapes = () => newShapeStore({ ydoc: sheetDoc }).getEntities();
  const getOtherShapes = () => newShapeStore({ ydoc: otherDoc }).getEntities();
  return {
    server,
    state,
    abort,
    loadSheet,
    updateUnopenedSheet,
    requestApp,
    call,
    sheetDoc,
    assetAPI,
    getShapes,
    getOtherShapes,
  };
}

const rectangle = { ref: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 100 };

describe("newRemoteMcpServer", () => {
  test("should provide the tools in the file that the relay has", async () => {
    const { server } = await setup();
    const { tools } = server;
    // Copy this file to "no-mans-folly-workers" when it's changed. See "Remote MCP" in "README.md".
    await expect(`${JSON.stringify({ instructions: server.instructions, tools }, undefined, 2)}\n`).toMatchFileSnapshot(
      "./remoteTools.json",
    );
  });

  test("should have neither tools for the user's device nor its token", async () => {
    const { server, call } = await setup();
    const names = server.tools.map((t) => t.name);
    expect(names).toContain("read_sheet");
    expect(names).not.toContain("get_connection_status");
    expect(names).not.toContain("export_svg");
    await expect(call("export_svg")).rejects.toThrow("export_svg");
  });

  test("should suggest reloading the app when the tab doesn't know a field", async () => {
    const { server, getShapes } = await setup();
    const args = { sheetId: "s", shapes: [rectangle], unknown: [] };
    const { content, isError } = await server.callTool("add_shapes", args);
    expect(isError).toBe(true);
    expect(JSON.stringify(content[0])).toContain("Unrecognized key");
    expect(JSON.stringify(content[1])).toContain("reload the app");
    expect(getShapes()).toEqual([]);
  });

  test("should add a sheet next to any sheet and edit it without opening it", async () => {
    const { call, requestApp, getShapes, getOtherShapes } = await setup();
    const { sheetId, isOpen } = await call("add_sheet", { sheetId: "t", name: "New" });
    expect(isOpen).toBe(false);
    expect(requestApp.mock.lastCall![0]).toMatchObject({ action: "add", name: "New", nextTo: "t", background: true });
    expect((await call("add_shapes", { sheetId, shapes: [rectangle] })).error).toBe(undefined);
    expect(getShapes()).toHaveLength(0);
    expect(getOtherShapes()).toHaveLength(1);
  });

  test("should edit the open sheet so that AI changes can be undone separately", async () => {
    const { call, sheetDoc, getShapes } = await setup();
    const origins: unknown[] = [];
    sheetDoc.on("update", (_, origin) => origins.push(origin));
    const { shapeIds } = await call("add_shapes", { sheetId: "s", shapes: [rectangle] });
    expect(getShapes().map((s) => s.id)).toEqual([shapeIds.a]);
    await call("update_shapes", { sheetId: "s", shapes: [{ id: shapeIds.a, x: 50 }] });
    expect(getShapes()[0].p).toEqual({ x: 50, y: 0 });
    expect((await call("read_sheet")).shapes[0].id).toBe(shapeIds.a);
    await call("delete_shapes", { sheetId: "s", ids: [shapeIds.a] });
    expect(getShapes()).toEqual([]);
    expect(new Set(origins)).toEqual(new Set([LOCAL_MCP_UPDATE_ORIGIN]));
  });

  test("should change nothing unless the call names an existing sheet", async () => {
    const { call, getShapes, getOtherShapes } = await setup();
    expect((await call("add_shapes", { shapes: [rectangle] })).error).toContain("sheetId");
    for (const [name, args] of [
      ["add_shapes", { shapes: [rectangle] }],
      ["update_shapes", { shapes: [{ id: "a", x: 1 }] }],
      ["update_table", { id: "a", deleteRows: [0] }],
      ["update_board", { id: "a", moveCards: [{ id: "b" }] }],
      ["delete_shapes", { ids: ["a"] }],
    ] as const) {
      expect((await call(name, { ...args, sheetId: "u" })).error).toContain("Sheet not found: u");
    }
    expect((await call("add_sheet", { name: "a", sheetId: "u" })).error).toContain("Sheet not found");
    expect([...getShapes(), ...getOtherShapes()]).toEqual([]);
  });

  test("should edit the sheet that isn't open", async () => {
    const { call, updateUnopenedSheet, assetAPI, getShapes, getOtherShapes } = await setup();
    const icons = [{ ref: "i", icon: "aws/AWS-Lambda", x: 200, y: 0 }];
    const res = await call("add_shapes", { sheetId: "t", shapes: [rectangle], icons });
    expect(res.sheetId).toBe("t");
    expect(res.note).toBe(undefined);
    expect(assetAPI.getAssetList()).toHaveLength(1);
    await call("update_shapes", { sheetId: "t", shapes: [{ id: res.shapeIds.a, x: 50 }] });
    expect(getOtherShapes().map((s) => s.p.x)).toEqual([50, 200]);
    updateUnopenedSheet.mockResolvedValueOnce({ saved: false });
    expect((await call("delete_shapes", { sheetId: "t", ids: [res.shapeIds.a] })).note).toContain("hasn't been saved");
    updateUnopenedSheet.mockRejectedValueOnce(new Error("The user opened this sheet"));
    expect((await call("delete_shapes", { sheetId: "t", ids: [res.shapeIds.a] })).error).toContain("opened this sheet");
    expect(getShapes()).toEqual([]);
  });

  test("should keep editing the target when the user switches sheets in the middle of the call", async () => {
    const { call, state, getShapes, getOtherShapes, updateUnopenedSheet } = await setup();
    const promise = call("add_shapes", { sheetId: "s", shapes: [{ ...rectangle, text: "a", fitText: true }] });
    state.sheetDoc = new Y.Doc();
    state.sheetDoc.meta = { sheetId: "t" };
    expect((await promise).error).toBe(undefined);
    expect(updateUnopenedSheet.mock.calls.map(([id]) => id)).toEqual(["s"]);
    expect(getShapes()).toEqual([]);
    expect(getOtherShapes()).toHaveLength(1);
  });

  test("should stop editing the sheet that isn't open when the user disallows it in the middle of the call", async () => {
    const { call, state, updateUnopenedSheet, getOtherShapes } = await setup();
    const update = updateUnopenedSheet.getMockImplementation()!;
    updateUnopenedSheet.mockImplementationOnce((...args) => {
      const ret = update(...args);
      state.canEdit = false;
      return ret;
    });
    expect((await call("add_shapes", { sheetId: "t", shapes: [rectangle] })).error).toContain("hasn't allowed editing");
    expect(getOtherShapes()).toEqual([]);
  });

  test("should not edit the same sheet of another diagram opened in the middle of the call", async () => {
    const { call, state, loadSheet, updateUnopenedSheet, getOtherShapes } = await setup();
    const copied = new Y.Doc();
    Y.applyUpdate(copied, Y.encodeStateAsUpdate(state.diagramDoc));
    loadSheet.mockImplementationOnce(async () => {
      state.diagramDoc = copied;
      return new Y.Doc();
    });
    const res = await call("add_shapes", { sheetId: "t", shapes: [rectangle] });
    expect(res.error).toContain("another diagram");
    expect(updateUnopenedSheet).not.toHaveBeenCalled();
    expect(getOtherShapes()).toEqual([]);

    expect((await call("add_shapes", { sheetId: "t", shapes: [rectangle] })).error).toBeUndefined();
  });

  test("should not let another call hide that the diagram was replaced", async () => {
    const { call, state, updateUnopenedSheet, requestApp } = await setup();
    requestApp.mockImplementationOnce(async (data) => {
      state.diagramDoc = new Y.Doc();
      Y.applyUpdate(state.diagramDoc, diagramUpdate);
      await call("read_sheet", { sheetId: "t" });
      return { type: "local-mcp-text-size-res", id: (data as { id: string }).id, size: { width: 20, height: 17 } };
    });
    const diagramUpdate = Y.encodeStateAsUpdate(state.diagramDoc);
    const res = await call("add_shapes", {
      sheetId: "t",
      icons: [{ ref: "a", icon: "aws/AWS-Lambda", x: 0, y: 0, label: "a" }],
    });
    expect(requestApp).toHaveBeenCalled();
    expect(res.error).toContain("another diagram");
    expect(updateUnopenedSheet).not.toHaveBeenCalled();
  });

  test("should tell that the content may be missing when the sheet that isn't open is empty", async () => {
    const { call } = await setup();
    expect((await call("read_sheet", { sheetId: "t" })).note).toContain("isn't in this browser yet");
    expect((await call("read_sheet", { sheetId: "s" })).note).toBeUndefined();
    await call("add_shapes", { sheetId: "t", shapes: [rectangle] });
    expect((await call("read_sheet", { sheetId: "t" })).note).toBeUndefined();
  });

  test("should only read unless the user allows editing", async () => {
    const { server, call, state, getShapes } = await setup();
    state.canEdit = false;
    const editing = server.tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    const args: Record<string, unknown> = {
      add_sheet: { name: "a" },
      rename_sheet: { name: "a" },
      open_sheet: {},
      add_shapes: { shapes: [rectangle] },
      update_shapes: { shapes: [{ id: "a", x: 1 }] },
      update_table: { id: "a", deleteRows: [0] },
      update_board: { id: "a", moveCards: [{ id: "b" }] },
      delete_shapes: { ids: ["a"] },
    };
    expect(editing.toSorted()).toEqual(Object.keys(args).toSorted());
    for (const name of editing) {
      expect((await call(name, { sheetId: "s", ...(args[name] as object) })).error).toContain("hasn't allowed editing");
    }
    expect(getShapes()).toEqual([]);
    expect((await call("list_sheets")).sheets).toEqual([
      { id: "s", name: "Sheet 1", isOpen: true },
      { id: "t", name: "Sheet 2" },
    ]);
    expect((await call("read_sheet", { sheetId: "t" })).total).toBe(0);
  });

  test("should change nothing when the situation changes in the middle of the call", async () => {
    const edits: [(v: Awaited<ReturnType<typeof setup>>) => void, string][] = [
      [({ state }) => (state.canEdit = false), "hasn't allowed editing"],
      [({ state }) => (state.blocked = true), "workspace"],
      [({ state }) => (state.ready = false), "still loading"],
      [({ abort }) => abort.abort(), "disconnected"],
    ];
    for (const [change, message] of edits) {
      const v = await setup();
      const text = v.call("add_shapes", { sheetId: "s", shapes: [{ ...rectangle, text: "a", fitText: true }] });
      const icon = v.call("add_shapes", { sheetId: "s", icons: [{ ref: "a", icon: "aws/AWS-Lambda", x: 0, y: 0 }] });
      change(v);
      expect((await text).error).toContain(message);
      expect((await icon).error).toContain(message);
      expect(v.getShapes()).toEqual([]);
      expect(v.assetAPI.getAssetList()).toEqual([]);
    }
  });

  test("should not save icons when the situation changes while downloading them", async () => {
    const v = await setup();
    const icon = v.call("add_shapes", { sheetId: "s", icons: [{ ref: "a", icon: "aws/AWS-Lambda", x: 0, y: 0 }] });
    await Promise.resolve();
    await Promise.resolve();
    v.state.canEdit = false;
    expect((await icon).error).toContain("hasn't allowed editing");
    expect(v.assetAPI.getAssetList()).toEqual([]);
  });

  test("should refuse sheets that the storage failed to load", async () => {
    const { call, state, loadSheet, getShapes } = await setup();
    state.loadFailed = true;
    expect((await call("read_sheet")).error).toContain("couldn't load");
    expect((await call("add_shapes", { sheetId: "s", shapes: [rectangle] })).error).toContain("couldn't load");
    expect(getShapes()).toEqual([]);
    loadSheet.mockRejectedValueOnce(new Error("Failed to load"));
    expect((await call("read_sheet", { sheetId: "t" })).error).toContain("couldn't load");
    expect((await call("open_sheet", { sheetId: "t" })).error).toBeUndefined();
  });

  test("should not leave broken updates when the sheet is replaced in the middle of the call", async () => {
    const { call, state } = await setup();
    const { shapeIds } = await call("add_shapes", { sheetId: "s", shapes: [rectangle] });
    const promise = call("update_shapes", { sheetId: "s", shapes: [{ id: shapeIds.a, text: "a", fitText: true }] });
    state.sheetDoc = new Y.Doc({ meta: { sheetId: "s" } });
    expect((await promise).error).toBeTruthy();
    expect(state.sheetDoc.store.pendingStructs).toBe(null);
    expect(state.sheetDoc.store.pendingDs).toBe(null);
  });

  test("should edit sheets having updates that wait for others", async () => {
    const { call, sheetDoc, getShapes } = await setup();
    // The second update can't be applied without the first one.
    const src = new Y.Doc();
    src.getMap("a").set("a", 1);
    const vector = Y.encodeStateVector(src);
    src.getMap("a").set("b", 1);
    Y.applyUpdate(sheetDoc, Y.encodeStateAsUpdate(src, vector));
    expect(sheetDoc.store.pendingStructs).not.toBe(null);

    expect((await call("add_shapes", { sheetId: "s", shapes: [rectangle] })).error).toBe(undefined);
    expect(getShapes()).toHaveLength(1);
    expect(sheetDoc.store.pendingStructs).not.toBe(null);
  });

  test("should tell to reload the app when the relay is newer", async () => {
    const { call } = await setup();
    await expect(call("new_tool")).rejects.toThrow("reload the app");
  });

  test("should save files of icons before adding them", async () => {
    const { call, assetAPI } = await setup();
    await call("add_shapes", { sheetId: "s", icons: [{ ref: "a", icon: "aws/AWS-Lambda", x: 0, y: 0 }] });
    expect(assetAPI.getAssetList().map(([id, file]) => [id, file.type])).toEqual([
      ["sabcdefghijkl.svg", "image/svg+xml"],
    ]);
  });

  test("should tell errors of the app", async () => {
    const { call } = await setup();
    expect((await call("view_sheet")).error).toBe("Failed");
  });
});
