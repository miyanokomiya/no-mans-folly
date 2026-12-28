import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { newWorkspaceSession } from "../composables/workspace/workspaceSession";
import { FileAccess } from "../utils/fileAccess";

interface PersistenceOption {
  generateUuid: () => string;
  fileAccess: FileAccess;
}

/**
 * Connects the workspace session to React. Everything about workspaces is in the session.
 */
export function usePersistence({ generateUuid, fileAccess }: PersistenceOption) {
  const [session] = useState(() => newWorkspaceSession({ generateUuid }));
  const state = useSyncExternalStore(session.watch, session.getState);

  useEffect(() => session.start(), [session]);

  /**
   * Pass "nextFileAccess" when it's being changed along with the type.
   */
  const setWorkspaceType = useCallback(
    (workspaceType: string, nextFileAccess = fileAccess) => session.setWorkspace(workspaceType, nextFileAccess),
    [session, fileAccess],
  );

  const saveToWorkspace = useCallback(
    (workspaceType: string) => session.saveToWorkspace(workspaceType, fileAccess, flushSync),
    [session, fileAccess],
  );

  return {
    workspaceType: state.workspaceType,
    setWorkspaceType,
    openSheet: session.openSheet,
    sheetLoadFailed: state.sheet.loadFailed,
    retryOpenSheet: session.retryOpenSheet,
    cleanCurrentSheet: session.cleanCurrentSheet,
    deleteSheetFile: session.deleteSheetFile,
    initDiagram: session.initDiagram,
    openDiagramFromWorkspace: session.openDiagramFromWorkspace,
    clearDiagram: session.clearDiagram,
    undoManager: state.undoManager,
    aiUndoManager: state.aiUndoManager,
    aiChangedSheetIds: state.aiChangedSheetIds,
    ready: state.ready,
    savePending: state.savePending,
    mergePending: state.mergePending,
    saveToWorkspace,
    flushSaveThrottles: session.flush,
    ...state.diagram.stores,
    ...state.sheet.stores,

    assetAPI: state.assetAPI,
    syncStatus: state.syncStatus,
    saving: state.saving,
    deletingFile: state.deletingFileCount > 0,
  };
}
