import * as Y from "yjs";
import { AppUndoManager } from "../contexts/AppCanvasContext";
import { useSyncExternalStore } from "react";
import { newCallback } from "../utils/stateful/reactives";

export function createAppUndoManager(undoManager: Y.UndoManager): AppUndoManager {
  // Items having nothing to revert are consumed without any event.
  const consumedCallback = newCallback();

  return {
    undo: () => {
      undoManager.undo();
      consumedCallback.dispatch();
    },
    redo: () => {
      undoManager.redo();
      consumedCallback.dispatch();
    },
    canUndo: () => undoManager.canUndo(),
    canRedo: () => undoManager.canRedo(),
    watch: (fn: () => void) => {
      undoManager.on("stack-item-added", fn);
      // Undoing can consume items without adding new one when there's nothing to revert.
      undoManager.on("stack-item-popped", fn);
      const unbind = consumedCallback.bind(fn);
      return () => {
        unbind();
        undoManager.off("stack-item-added", fn);
        undoManager.off("stack-item-popped", fn);
      };
    },
    setCaptureTimeout: (timeout = 0) => {
      undoManager.captureTimeout = timeout;
    },
  };
}

export function useCanUndoRedo(appUndoManager: AppUndoManager) {
  // The manager is replaced when the sheet changes.
  const canUndo = useSyncExternalStore(appUndoManager.watch, appUndoManager.canUndo);
  const canRedo = useSyncExternalStore(appUndoManager.watch, appUndoManager.canRedo);
  return [canUndo, canRedo];
}
