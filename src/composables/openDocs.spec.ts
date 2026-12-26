import { expect, test, vi } from "vitest";
import * as Y from "yjs";
import { newOpenDiagram, newOpenSheet } from "./openDocs";

test("newOpenDiagram: should dispose everything together", () => {
  const attachment = { destroy: vi.fn() };
  const target = newOpenDiagram(new Y.Doc(), attachment);
  const onDestroy = vi.fn();
  target.doc.on("destroy", onDestroy);
  const onSheetChange = vi.fn();
  target.stores.sheetStore.watch(onSheetChange);
  target.stores.sheetStore.addEntity({ id: "a", findex: "a", name: "a" });
  expect(onSheetChange).toHaveBeenCalledTimes(1);

  target.dispose();
  expect(onDestroy).toHaveBeenCalledTimes(1);
  expect(attachment.destroy).toHaveBeenCalledTimes(1);
  target.stores.sheetStore.addEntity({ id: "b", findex: "b", name: "b" });
  expect(onSheetChange).toHaveBeenCalledTimes(1);
});

test("newOpenSheet: should dispose everything together, including what was attached later", () => {
  const target = newOpenSheet(new Y.Doc());
  expect(target.loadFailed).toBe(false);
  const attachment = { destroy: vi.fn() };
  target.attach(attachment);
  const onDestroy = vi.fn();
  target.doc.on("destroy", onDestroy);

  target.dispose();
  expect(onDestroy).toHaveBeenCalledTimes(1);
  expect(attachment.destroy).toHaveBeenCalledTimes(1);
});
