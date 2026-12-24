import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { newLocalMcpUndoManager } from "./localMcpUndo";
import { LOCAL_MCP_UPDATE_ORIGIN } from "./localMcp";
import { newShapeStore, ShapeStore } from "../../stores/shapes";
import { DocumentStore, newDocumentStore } from "../../stores/documents";
import { createShape, getCommonStruct } from "../../shapes";
import { RectangleShape } from "../../shapes/rectangle";

function setup() {
  const ydoc = new Y.Doc();
  const shapeStore = newShapeStore({ ydoc });
  const documentStore = newDocumentStore({ ydoc });
  const scopes = [shapeStore.getScope(), documentStore.getScope()];
  const userUndo = new Y.UndoManager(scopes, { captureTimeout: 0 });
  const aiUndo = newLocalMcpUndoManager(scopes);

  function editByAI(fn: (shapeStore: ShapeStore, documentStore: DocumentStore) => void) {
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    const vector = Y.encodeStateVector(remote);
    remote.transact(() => fn(newShapeStore({ ydoc: remote }), newDocumentStore({ ydoc: remote })));
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(remote, vector), LOCAL_MCP_UPDATE_ORIGIN);
  }

  const getX = (id: string) => shapeStore.getEntity(id)?.p.x;
  const getText = (id: string) =>
    documentStore
      .getDocMap()
      [id]?.map((d) => d.insert)
      .join("");
  return { shapeStore, documentStore, userUndo, aiUndo, editByAI, getX, getText };
}

function getShape(id: string) {
  return createShape<RectangleShape>(getCommonStruct, "rectangle", { id, findex: id, p: { x: 0, y: 0 } });
}
const x = (x: number) => ({ p: { x, y: 0 } });

describe("newLocalMcpUndoManager", () => {
  test("should undo and redo only AI edits one by one", () => {
    const { shapeStore, userUndo, aiUndo, editByAI, getX } = setup();
    shapeStore.addEntity(getShape("a"));
    shapeStore.addEntity(getShape("b"));
    expect(aiUndo.canUndo()).toBe(false);

    editByAI((s) => s.patchEntity("a", x(1)));
    editByAI((s) => s.patchEntity("a", x(2)));
    shapeStore.patchEntity("b", x(10));

    aiUndo.undo();
    expect([getX("a"), getX("b")]).toEqual([1, 10]);
    aiUndo.undo();
    expect([getX("a"), getX("b")]).toEqual([0, 10]);
    expect(aiUndo.canUndo()).toBe(false);
    aiUndo.redo();
    expect([getX("a"), getX("b")]).toEqual([1, 10]);

    userUndo.undo();
    expect([getX("a"), getX("b")]).toEqual([1, 0]);
  });

  test("should restore shapes and text deleted by AI", () => {
    const { shapeStore, documentStore, aiUndo, editByAI, getX, getText } = setup();
    shapeStore.addEntity(getShape("a"));
    documentStore.addDoc("a", [{ insert: "text\n" }]);
    shapeStore.patchEntity("a", x(5));
    editByAI((s, d) => {
      s.deleteEntities(["a"]);
      d.deleteDocs(["a"]);
    });
    expect(getX("a")).toBe(undefined);
    aiUndo.undo();
    expect(getX("a")).toBe(5);
    expect(getText("a")).toBe("text\n");
  });

  test("should keep what the user changed after AI edits", () => {
    const { shapeStore, aiUndo, editByAI, getX } = setup();
    shapeStore.addEntity(getShape("a"));
    editByAI((s) => s.patchEntity("a", { ...x(1), rotation: 1 }));
    shapeStore.patchEntity("a", x(2));
    aiUndo.undo();
    expect(getX("a")).toBe(2);
    expect(shapeStore.getEntity("a")?.rotation).toBe(0);
  });

  test("should delete shapes added by AI even if the user changed them", () => {
    const { shapeStore, userUndo, aiUndo, editByAI, getX } = setup();
    editByAI((s) => s.addEntity(getShape("a")));
    shapeStore.patchEntity("a", x(2));
    aiUndo.undo();
    expect(getX("a")).toBe(undefined);
    userUndo.undo();
    expect(shapeStore.getEntities()).toEqual([]);
    aiUndo.redo();
    expect(shapeStore.getEntity("a")?.type).toBe("rectangle");
  });
});
