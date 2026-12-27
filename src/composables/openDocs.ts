import * as Y from "yjs";
import { newDiagramStore } from "../stores/diagram";
import { newDocumentStore } from "../stores/documents";
import { newLayerStore } from "../stores/layers";
import { newShapeStore } from "../stores/shapes";
import { newSheetStore } from "../stores/sheets";

/** Something that lives as long as the doc, such as the copy of the doc in the browser. */
type Attachment = { destroy: () => unknown };

/**
 * The doc of the diagram and everything derived from it. They have to be replaced and disposed together.
 */
export function newOpenDiagram(doc: Y.Doc, attachment?: Attachment) {
  const stores = { diagramStore: newDiagramStore({ ydoc: doc }), sheetStore: newSheetStore({ ydoc: doc }) };

  return {
    doc,
    stores,
    dispose() {
      doc.destroy();
      attachment?.destroy();
      stores.diagramStore.dispose();
      stores.sheetStore.dispose();
    },
  };
}
export type OpenDiagram = ReturnType<typeof newOpenDiagram>;

/**
 * The doc of the sheet and everything derived from it. They have to be replaced and disposed together.
 * Set "loadFailed" true when the doc lacks its content because its file couldn't be loaded.
 */
export function newOpenSheet(doc: Y.Doc, attachment?: Attachment, loadFailed = false) {
  const stores = {
    layerStore: newLayerStore({ ydoc: doc }),
    shapeStore: newShapeStore({ ydoc: doc }),
    documentStore: newDocumentStore({ ydoc: doc }),
  };

  function disposeStores() {
    stores.layerStore.dispose();
    stores.shapeStore.dispose();
    stores.documentStore.dispose();
  }

  return {
    doc,
    stores,
    loadFailed,
    attach(val: Attachment) {
      attachment = val;
    },
    dispose() {
      doc.destroy();
      attachment?.destroy();
      disposeStores();
    },
    /** Use this when the doc lives longer than this. */
    disposeStores,
  };
}
export type OpenSheet = ReturnType<typeof newOpenSheet>;
