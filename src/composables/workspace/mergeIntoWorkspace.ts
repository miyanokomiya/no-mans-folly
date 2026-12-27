import * as Y from "yjs";
import { newDiagramStore } from "../../stores/diagram";
import { DIAGRAM_FILE_NAME, FileAccess } from "../../utils/fileAccess";
import { newFileInMemoryAccess } from "../fileInMemoryAccess";
import { OpenDiagram, OpenSheet } from "../openDocs";
import { KeyedQueue } from "../../utils/stateful/keyedQueue";

type Option = {
  /** The workspace to save to. Its directory has to be open. */
  fileAccess: FileAccess;
  /** Has sheets that aren't open, and assets. */
  fileInMemoryAccess: ReturnType<typeof newFileInMemoryAccess>;
  diagram: OpenDiagram;
  sheet: OpenSheet;
  /** Every process saving sheets should share this. */
  saveQueue: KeyedQueue;
};

/**
 * Merges the diagram that has no workspace into the files of the workspace.
 * Returns updates having the merged content. They have to be applied to open docs.
 *
 * When this throws an error, files in the workspace don't lose their content.
 */
export async function mergeIntoWorkspace({
  fileAccess,
  fileInMemoryAccess,
  diagram,
  sheet,
  saveQueue,
}: Option): Promise<{ diagramUpdate: Uint8Array; sheetUpdate?: Uint8Array }> {
  const openSheetId = sheet.doc.meta?.sheetId;
  const docs: Y.Doc[] = [];
  const loadFile = async (load: (doc: Y.Doc) => Promise<true | undefined>) => {
    const doc = new Y.Doc();
    docs.push(doc);
    if (!(await load(doc))) throw new Error("Failed to load the file");
    return doc;
  };
  const assertSaved = (result: true | undefined) => {
    if (!result) throw new Error("Failed to save the file");
  };

  try {
    // Load all files before saving any of them, so that no content changes when some of them are unavailable.
    const savedDiagram = await loadFile((doc) => fileAccess.openDoc(DIAGRAM_FILE_NAME, doc));
    const savedSheets = new Map<string, Y.Doc>();
    for (const { id } of diagram.stores.sheetStore.getEntities()) {
      savedSheets.set(id, await loadFile((doc) => fileAccess.openSheet(id, doc)));
    }

    // Merge and save all sheets
    for (const [id, doc] of savedSheets) {
      if (id === openSheetId) {
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(sheet.doc));
      } else {
        await fileInMemoryAccess.openSheet(id, doc);
      }
      await saveQueue.run(id, async () => {
        // Other tabs may have saved the sheet since it was loaded.
        if (!(await fileAccess.openSheet(id, doc))) throw new Error("Failed to load the file");
        assertSaved(await fileAccess.overwriteSheetDoc(id, doc));
      });
    }

    // Merge and save the diagram
    Y.applyUpdate(savedDiagram, Y.encodeStateAsUpdate(diagram.doc));
    // Keep the current ID, because others in the room refer to it.
    const diagramId = diagram.doc.meta?.diagramId;
    const savedDiagramStore = newDiagramStore({ ydoc: savedDiagram });
    if (diagramId && savedDiagramStore.getEntity().id !== diagramId) {
      savedDiagramStore.patchEntity({ id: diagramId });
    }
    savedDiagramStore.dispose();
    assertSaved(await fileAccess.overwriteDiagramDoc(savedDiagram));

    // Merge and save all assets
    // This is the last step because assets received in the meantime should be saved as well.
    for (const [name, data] of fileInMemoryAccess.assetMap) {
      await fileAccess.saveAsset(name, data);
    }

    const savedSheet = savedSheets.get(openSheetId);
    return {
      sheetUpdate: savedSheet && Y.encodeStateAsUpdate(savedSheet),
      diagramUpdate: Y.encodeStateAsUpdate(savedDiagram),
    };
  } finally {
    docs.forEach((doc) => doc.destroy());
  }
}
