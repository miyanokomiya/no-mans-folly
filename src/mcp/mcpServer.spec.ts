import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { AppBridge } from "./appBridge";
import type { AddSheetOption } from "../composables/realtime/core";
import { newIconLibrary } from "./iconLibrary";
import { newMcpServer } from "./mcpServer";

/**
 * Behaves as the app having an open sheet.
 */
async function setup() {
  const sheet = new Y.Doc();
  let openSheetId = "s";
  const wait = () => new Promise((resolve) => setTimeout(resolve, 1));
  const addSheetOptions: AddSheetOption[] = [];
  const bridge = {
    listen: async () => {},
    isConnected: () => true,
    getSheets: () => ({
      sheets: [
        { id: "s", name: "Sheet" },
        { id: "t", name: "Sheet 2" },
        { id: "new a", name: "a" },
      ],
      openSheetId,
    }),
    fetchSheetDoc: async () => {
      await wait();
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(sheet));
      return doc;
    },
    measureText: async () => {
      await wait();
      return { width: 20, height: 17 };
    },
    fetchPreview: async (sheetId: string, target: { area?: unknown; shapeIds?: string[] }) => {
      if (target.shapeIds?.includes("x")) throw new Error("Shape not found: x");
      if (target.shapeIds?.includes("old")) throw new Error("The user switched sheets.");
      if (sheetId === "t") return { data: "bb", mimeType: "image/png", scale: 2 };
      return { data: "aa", mimeType: "image/png", area: target.area, scale: 1, shapeIds: target.shapeIds };
    },
    addSheet: async (name: string, option: AddSheetOption) => {
      await wait();
      if (name === "slow") throw new Error("Still loading");
      addSheetOptions.push(option);
      if (!option.background || name === "old") openSheetId = `new ${name}`;
      return `new ${name}`;
    },
    sendSheetUpdate: async (_: string, update: Uint8Array) => {
      Y.applyUpdate(sheet, update);
      return {};
    },
    saveAssets: async () => {},
  } as unknown as AppBridge;
  const icons = newIconLibrary({
    fetch: async (url) => {
      if (`${url}`.endsWith("aws/index.json")) {
        const index = { "Arch_AWS-Lambda_64.svg": "sabcdefghijkl.svg", "Arch_AWS-Broken_64.svg": "sabcdefghijkm.svg" };
        return new Response(JSON.stringify(index));
      }
      if (`${url}`.endsWith("gcp/index.json")) return new Response("{}");
      if (`${url}`.endsWith("Lambda_64.svg")) return new Response("<svg></svg>");
      return new Response("", { status: 404 });
    },
  });
  const server = newMcpServer({ bridge, icons, version: "0.0.0" });

  const resolvers = new Map<number, (message: any) => void>();
  const transport: any = {
    start: async () => {},
    close: async () => {},
    send: async (message: any) => resolvers.get(message.id)?.(message),
  };
  await server.connect(transport);

  let id = 0;
  function request(method: string, params: unknown): Promise<any> {
    id += 1;
    const ret = new Promise((resolve) => resolvers.set(id, resolve));
    transport.onmessage({ jsonrpc: "2.0", id, method, params });
    return ret;
  }
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
  transport.onmessage({ jsonrpc: "2.0", method: "notifications/initialized" });

  const call = async (name: string, args: unknown) => {
    const { result } = await request("tools/call", { name, arguments: args });
    const { text } = result.content.at(-1);
    if (result.isError) return { error: text };
    return { ...JSON.parse(text), ...(result.content.length > 1 ? { image: result.content[0] } : {}) };
  };
  return Object.assign(call, { addSheetOptions });
}

describe("newMcpServer", () => {
  test("should apply parallel edits one by one, regardless of failed ones", async () => {
    const call = await setup();
    const { shapeIds } = await call("add_shapes", { tables: [{ ref: "t", x: 0, y: 0, rows: [["a"], ["b"]] }] });
    const id = shapeIds.t;
    const results = await Promise.all([
      call("update_table", { id, insertRows: [{ before: 1, cells: ["1"] }] }),
      call("update_table", { id: "unknown", deleteRows: [0] }),
      call("update_table", { id, insertRows: [{ before: 1, cells: ["2"] }] }),
    ]);
    expect(results[0].rows).toEqual([["a"], ["1"], ["b"]]);
    expect(results[1].error).toContain("not found");
    expect(results[2].rows).toEqual([["a"], ["2"], ["1"], ["b"]]);

    const { shapes } = await call("read_sheet", {});
    expect(shapes[0].rows).toEqual(results[2].rows);
    expect(shapes[0].bounds.height).toBe(results[2].bounds.height);
  });

  test("should accept text having parts, and explain invalid ones", async () => {
    const call = await setup();
    const add = (text: unknown) =>
      call("add_shapes", { shapes: [{ ref: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 100, text }] });
    const parts = ["a", { text: "b", bold: true, list: "bullet" }];
    const { shapeIds } = await add(parts);
    await call("add_shapes", { tables: [{ ref: "t", x: 0, y: 0, rows: [["c", { text: parts }]] }] });
    const { shapes } = await call("read_sheet", {});
    expect(shapes[0]).toMatchObject({ id: shapeIds.a, textParts: [{ text: "a" }, { text: "b", bold: true }] });
    expect(shapes[1]).toMatchObject({ rows: [["c", "ab"]] });
    expect((await call("update_shapes", { shapes: [{ id: shapeIds.a, text: shapes[0].textParts }] })).error).toBe(
      undefined,
    );

    for (const text of [{ text: "a" }, [{ text: "a", list: "number" }]]) {
      expect((await add(text)).error).toContain("array of up to 500 parts");
    }
    expect((await add([{ text: "a", color: "#ff0000" }])).error).toContain('Unrecognized key: "color"');
    const res = await call("add_shapes", { tables: [{ ref: "t", x: 0, y: 0, rows: [["c", parts]] }] });
    expect(res.error).toContain("Put parts in the object");
  });

  test("should refuse unknown fields without changing anything", async () => {
    const call = await setup();
    const shape = { ref: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 100 };
    for (const args of [
      { shapes: [shape], unknown: [{ ref: "b" }] },
      { shapes: [{ ...shape, unknown: 1 }] },
      { tables: [{ ref: "t", x: 0, y: 0, rows: [[{ text: "a", unknown: 1 }]] }] },
      { connectors: [{ from: { x: 0, y: 0, unknown: 1 }, to: { x: 1, y: 1 } }] },
      { boards: [{ ref: "b", x: 0, y: 0, columns: [{ ref: "c", unknown: 1 }] }] },
    ]) {
      expect((await call("add_shapes", args)).error).toContain('Unrecognized key: "unknown"');
    }
    const ends = { from: { ref: "a", side: "top" }, to: { x: 1, y: 1 } };
    expect((await call("add_shapes", { connectors: [ends] })).error).toContain(
      "Both ends must be a string, or a point",
    );
    expect((await call("read_sheet", {})).shapes).toEqual([]);
    expect((await call("read_sheet", { unknown: 1 })).error).toContain('Unrecognized key: "unknown"');
  });

  test("should create a board and update it", async () => {
    const call = await setup();
    const columns = [{ ref: "todo", title: "To do" }, { ref: "done" }];
    const { shapeIds } = await call("add_shapes", {
      boards: [{ ref: "b", x: 0, y: 0, columns, cards: [{ ref: "c", column: "todo", text: "a" }] }],
    });
    expect((await call("update_board", { id: shapeIds.b })).error).toContain("Nothing to update");
    const res = await call("update_board", { id: shapeIds.b, moveCards: [{ id: shapeIds.c, column: shapeIds.done }] });
    expect(res.boardBounds[shapeIds.c].x).toBeGreaterThan(300);
    const { shapes } = await call("read_sheet", {});
    expect(shapes.at(-1)).toMatchObject({ id: shapeIds.c, columnId: shapeIds.done, text: "a" });
  });

  test("should return the image of the sheet", async () => {
    const call = await setup();
    const area = { x: 1, y: 2, width: 3, height: 4 };
    const res = await call("view_sheet", { area, shapeIds: ["x"] });
    expect(res).toEqual({ sheetId: "s", area, scale: 1, image: { type: "image", data: "aa", mimeType: "image/png" } });
    expect((await call("view_sheet", { shapeIds: ["x"] })).error).toContain("Shape not found");
    expect(await call("view_sheet", { sheetId: "t" })).toMatchObject({ sheetId: "t", scale: 2, image: { data: "bb" } });
    expect((await call("view_sheet", { sheetId: "u" })).error).toBe("Sheet not found: u");
  });

  test("should tell to reload the app when it can show only the open sheet", async () => {
    const call = await setup();
    expect((await call("view_sheet", { sheetId: "t", shapeIds: ["old"] })).error).toContain("reload the app");
    expect((await call("view_sheet", { shapeIds: ["old"] })).error).toBe("The user switched sheets.");
  });

  test("should find icons and place them by name", async () => {
    const call = await setup();
    const { results } = await call("find_icons", { queries: ["lambda function", "zzz"] });
    expect(results).toEqual([
      { query: "lambda function", icons: ["aws/AWS-Lambda"], partial: true },
      { query: "zzz", icons: [] },
    ]);

    const icon = { ref: "a", icon: "aws/AWS-Lambda", x: 0, y: 0, label: "Resize" };
    const { shapeIds, iconBounds } = await call("add_shapes", { icons: [icon] });
    expect(iconBounds.a).toEqual({ x: 0, y: 0, width: 50, height: 71 });
    const { shapes } = await call("read_sheet", {});
    const image = shapes.find((s: any) => s.id === shapeIds.a);
    expect(image).toMatchObject({ type: "image", icon: "aws/AWS-Lambda" });
    expect(image.assetId).toBe(undefined);

    const { error } = await call("add_shapes", {
      icons: [icon, { ...icon, ref: "b", icon: "aws/Lambda" }, { ...icon, ref: "c", icon: "aws/AWS-Broken" }],
    });
    expect(error).toContain("Icon not found: aws/Lambda. Similar ones: aws/AWS-Lambda");
    expect(error).toContain("Couldn't get the file of the icon: aws/AWS-Broken");
    expect((await call("read_sheet", {})).total).toBe(3);
  });

  test("should cancel waiting edits when the preceding call fails to open the sheet", async () => {
    const call = await setup();
    const add = () => call("add_shapes", { texts: [{ ref: "a", x: 0, y: 0, text: "a" }] });
    expect(await call("add_sheet", { name: " a ", open: true })).toEqual({ sheetId: "new a", name: "a", isOpen: true });
    const [first, slow, ...waiting] = await Promise.all([
      add(),
      call("add_sheet", { name: "slow", open: true }),
      add(),
      add(),
    ]);
    expect(first.error).toBe(undefined);
    expect(slow.error).toBe("Still loading");
    waiting.forEach((res) => expect(res.error).toContain("Nothing was changed"));
    expect((await add()).error).toBe(undefined);
    expect((await call("read_sheet", {})).total).toBe(2);
  });

  test("should add a sheet without opening it by default", async () => {
    const call = await setup();
    expect(await call("add_sheet", { name: "a" })).toEqual({ sheetId: "new a", name: "a", isOpen: false });
    expect(await call("add_sheet", { name: "b", sheetId: "t" })).toEqual({
      sheetId: "new b",
      name: "b",
      isOpen: false,
    });
    expect(call.addSheetOptions).toEqual([
      { nextTo: "s", background: true },
      { nextTo: "t", background: true },
    ]);
    expect((await call("add_sheet", { name: "c", sheetId: "x" })).error).toContain("Sheet not found");
    // Old apps ignore the option.
    expect(await call("add_sheet", { name: "old" })).toMatchObject({ isOpen: true });
  });

  test("should not cancel waiting edits when adding a sheet without opening it fails", async () => {
    const call = await setup();
    const [slow, add] = await Promise.all([
      call("add_sheet", { name: "slow" }),
      call("add_shapes", { texts: [{ ref: "a", x: 0, y: 0, text: "a" }] }),
    ]);
    expect(slow.error).toBe("Still loading");
    expect(add.error).toBe(undefined);
  });
});
