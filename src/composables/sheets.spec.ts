import { expect, test } from "vitest";
import * as Y from "yjs";
import { newSheetStore } from "../stores/sheets";
import { generateKeyBetween } from "../utils/findex";
import { addSheetNextTo } from "./sheets";
import { createColor } from "../models/factories";

test("addSheetNextTo: should add new sheet next to the selected one and inherit its background", () => {
  const sheetStore = newSheetStore({ ydoc: new Y.Doc() });
  const findex = generateKeyBetween(null, null);
  const bgcolor = createColor(1, 2, 3);
  sheetStore.addEntity({ id: "a", findex, name: "A", bgcolor });
  sheetStore.addEntity({ id: "b", findex: generateKeyBetween(findex, null), name: "B" });
  sheetStore.selectSheet("a");

  addSheetNextTo(sheetStore, "c", "C");
  expect(sheetStore.getEntities().map((s) => s.id)).toEqual(["a", "c", "b"]);
  expect(sheetStore.getEntity("c")).toMatchObject({ name: "C", bgcolor });
  expect(sheetStore.getSelectedSheet()?.id).toBe("a");

  addSheetNextTo(sheetStore, "d", "D", "b");
  expect(sheetStore.getEntities().map((s) => s.id)).toEqual(["a", "c", "b", "d"]);
  expect(sheetStore.getEntity("d")?.bgcolor).toBe(undefined);
});
