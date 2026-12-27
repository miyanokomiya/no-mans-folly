import * as Y from "yjs";

type Kept = { doc: Y.Doc; undoManager: Y.UndoManager };

/**
 * Keeps histories of AI edits while their sheets aren't open.
 * Files don't have content deleted by AI, so that each history works only with the doc in which the edits were made.
 * => The doc is kept along with its history, and has to be used when the sheet opens again.
 */
export function newLocalMcpUndoKeeper() {
  const keptMap = new Map<string, Kept>();

  function drop(sheetId: string) {
    const kept = keptMap.get(sheetId);
    if (!kept) return;

    keptMap.delete(sheetId);
    kept.undoManager.destroy();
    kept.doc.destroy();
  }

  return {
    /**
     * Returns true when they're kept. Neither of them should be destroyed by the caller in that case.
     */
    keep(sheetId: string, doc: Y.Doc, undoManager: Y.UndoManager): boolean {
      if (!undoManager.canUndo() && !undoManager.canRedo()) return false;

      drop(sheetId);
      keptMap.set(sheetId, { doc, undoManager });
      return true;
    },

    /**
     * Returns the kept doc having the latest content of the sheet. It stays here until it's taken.
     * "latestDoc" and "pendingUpdates" should have the whole content of the sheet.
     */
    restore(sheetId: string, latestDoc: Y.Doc, pendingUpdates: Uint8Array[]): Y.Doc | undefined {
      const kept = keptMap.get(sheetId);
      if (!kept) return;

      // The sheet may have been replaced. e.g. cleaned up in another tab
      // Old content would come back if it were merged.
      if (!hasContentOf(latestDoc, pendingUpdates, kept.doc)) {
        drop(sheetId);
        return;
      }

      Y.applyUpdate(kept.doc, Y.encodeStateAsUpdate(latestDoc));
      return kept.doc;
    },

    has: (doc: Y.Doc): boolean => Array.from(keptMap.values()).some((kept) => kept.doc === doc),

    /**
     * Returns the history of the doc, and stops keeping them.
     */
    take(doc: Y.Doc): Y.UndoManager | undefined {
      for (const [sheetId, kept] of keptMap) {
        if (kept.doc !== doc) continue;
        keptMap.delete(sheetId);
        return kept.undoManager;
      }
      return;
    },

    clear() {
      Array.from(keptMap.keys()).forEach(drop);
    },
  };
}

function hasContentOf(latestDoc: Y.Doc, pendingUpdates: Uint8Array[], doc: Y.Doc): boolean {
  const merged = new Y.Doc();
  try {
    [Y.encodeStateAsUpdate(latestDoc), ...pendingUpdates].forEach((update) => Y.applyUpdate(merged, update));
    let changed = false;
    merged.once("update", () => (changed = true));
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(doc));
    return !changed;
  } catch (e) {
    console.error("Failed to compare docs", e);
    return false;
  } finally {
    merged.destroy();
  }
}
