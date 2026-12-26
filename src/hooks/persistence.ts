import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DiagramStore, newDiagramStore } from "../stores/diagram";
import { SheetStore, newSheetStore } from "../stores/sheets";
import { LayerStore, newLayerStore } from "../stores/layers";
import { ShapeStore, newShapeStore } from "../stores/shapes";
import { DocumentStore, newDocumentStore } from "../stores/documents";
import { DIAGRAM_FILE_NAME, FileAccess } from "../utils/fileAccess";
import { newKeyedQueue } from "../utils/stateful/keyedQueue";
import { newLeveledThrottle } from "../utils/stateful/throttle";
import { COLORS } from "../utils/color";
import { newFeatureFlags } from "../composables/featureFlags";
import { getSheetIdFromQuery } from "../utils/route";
import { generateKeyBetween } from "../utils/findex";
import { AssetAPI, newFileAssetAPI } from "../composables/assetAPI";
import {
  closeWSClient,
  newWSChannel,
  postConnectionInfo,
  requestSheetSync,
} from "../composables/realtime/websocketChannel";
import { setRemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import { newLocalMcpUndoManager } from "../composables/realtime/localMcpUndo";
import { newFileInMemoryAccess } from "../composables/fileInMemoryAccess";
import { applyUpdates, newSheetUpdateMerger } from "../composables/sheetUpdateMerger";
import { i18n } from "../i18n";

const INDEXEDDB_DIAGRAM_KEY = "test-project-diagram";
// This has to be different from external ones so that the updates are saved.
const HELD_UPDATE_ORIGIN = "held-update";
// This isn't a target of undo, unlike updates having no origin.
const WORKSPACE_MERGE_ORIGIN = "workspace-merge";
const SYNC_THROTTLE_INTERVALS = [5000, 20000, 40000, 60000];

const { indexedDBMode } = newFeatureFlags();

interface PersistenceOption {
  generateUuid: () => string;
  fileAccess: FileAccess;
}

export function usePersistence({ generateUuid, fileAccess }: PersistenceOption) {
  // Empty refers to "file-in-memory" that is the default when no workspace opens
  const [workspaceType, setWorkspaceType] = useState("");

  const [diagramDoc, setDiagramDoc] = useState(() => new Y.Doc());
  const [dbProviderDiagram, setDbProviderDiagram] = useState<IndexeddbPersistence | undefined>();
  const [sheetDoc, setSheetDoc] = useState(() => new Y.Doc());
  const [dbProviderSheet, setDbProviderSheet] = useState<IndexeddbPersistence | undefined>();
  const [ready, setReady] = useState(false);
  const [sheetLoadFailed, setSheetLoadFailed] = useState(false);
  const [savePending, setSavePending] = useState({ diagram: false, sheet: false });
  const [syncStatus, setSyncStatus] = useState<"ok" | "autherror" | "unknownerror">("ok");
  const [mergePending, setMergePending] = useState(false);
  const [saving, setSaving] = useState({ diagram: false, sheet: false });

  // The latest sheet requested to open. Older requests in progress should be discarded.
  const sheetRequestRef = useRef<{ sheetId: string } | undefined>(undefined);
  // The doc that hasn't been synchronized with the room since it was opened.
  const sheetToSyncRef = useRef<Y.Doc | undefined>(undefined);
  // Updates of sheets that aren't open, received while the diagram is being saved to a workspace.
  const updatesDuringSaveRef = useRef<{ sheetId: string; update: Uint8Array }[] | undefined>(undefined);
  // Different processes can save the same sheet.
  const [sheetSaveQueue] = useState(() => newKeyedQueue());

  const [fileInMemoryAccess, setFileInMemoryAccess] = useState(() => newFileInMemoryAccess());
  const activeFileAccess = useMemo(() => {
    return workspaceType ? fileAccess : fileInMemoryAccess;
  }, [workspaceType, fileAccess, fileInMemoryAccess]);
  const assetAPI = useMemo<AssetAPI>(() => {
    return newFileAssetAPI(activeFileAccess);
  }, [activeFileAccess]);

  const [diagramStores, setDiagramStores] = useState<{
    diagramStore: DiagramStore;
    sheetStore: SheetStore;
  }>(() => ({
    diagramStore: newDiagramStore({ ydoc: diagramDoc }),
    sheetStore: newSheetStore({ ydoc: diagramDoc }),
  }));

  const [sheetStores, setSheetStores] = useState<{
    layerStore: LayerStore;
    shapeStore: ShapeStore;
    documentStore: DocumentStore;
  }>(() => ({
    layerStore: newLayerStore({ ydoc: sheetDoc }),
    shapeStore: newShapeStore({ ydoc: sheetDoc }),
    documentStore: newDocumentStore({ ydoc: sheetDoc }),
  }));

  const handleSyncError = useCallback((e: any) => {
    if ("status" in e && e.status === 401) {
      setSyncStatus("autherror");
    } else {
      setSyncStatus("unknownerror");
    }
  }, []);

  // Mergers of previous workspaces can still have changes to save.
  const [pendingMergers] = useState(() => new Set<object>());
  const sheetUpdateMerger = useMemo(() => {
    const key = {};
    return newSheetUpdateMerger({
      fileAccess: activeFileAccess,
      intervals: SYNC_THROTTLE_INTERVALS,
      saveQueue: sheetSaveQueue,
      onSaved: saveIndexeddbPersistence,
      onPendingChange: (pending) => {
        if (pending) {
          pendingMergers.add(key);
        } else {
          pendingMergers.delete(key);
        }
        setMergePending(pendingMergers.size > 0);
      },
    });
  }, [activeFileAccess, sheetSaveQueue, pendingMergers]);

  // Docs that shouldn't be saved anymore, because they're being replaced and may not belong to the current workspace.
  const [detachedDocs] = useState(() => new WeakSet<Y.Doc>());
  // Updates of the merger that were applied to the doc. They have to be kept in the merger until the doc is saved.
  const [appliedUpdatesMap] = useState(() => new WeakMap<Y.Doc, Uint8Array[]>());
  // Throttles for the current docs and workspace. Others shouldn't be scheduled again.
  const [activeThrottles] = useState(() => new WeakSet<object>());

  const loadIndependentSheet = useCallback(
    async (sheetId: string) => {
      const nextSheetDoc = createSheetDoc(sheetId);

      if (activeFileAccess.hasHandle()) {
        try {
          await activeFileAccess.openSheet(sheetId, nextSheetDoc);
          return nextSheetDoc;
        } catch (e) {
          // Never return the empty doc, because it can't be told from the sheet having no shapes.
          nextSheetDoc.destroy();
          throw e;
        }
      }

      const sheetProvider = newIndexeddbPersistence(sheetId, nextSheetDoc);
      await sheetProvider?.whenSynced;
      await sheetProvider?.destroy();
      return nextSheetDoc;
    },
    [activeFileAccess],
  );

  const undoManager = useMemo(() => {
    return new Y.UndoManager(
      // Must be ones in the same Y.Doc
      Object.values(sheetStores ?? []).map((s) => s.getScope()),
      {
        captureTimeout: 0,
      },
    );
  }, [sheetStores]);

  const aiUndoManager = useMemo(() => {
    return newLocalMcpUndoManager(Object.values(sheetStores).map((s) => s.getScope()));
  }, [sheetStores]);

  const saveDiagramUpdateThrottle = useMemo(() => {
    const throttle = newLeveledThrottle(async () => {
      setSaving((v) => ({ ...v, diagram: true }));
      try {
        if (detachedDocs.has(diagramDoc)) return;
        if (workspaceType) {
          await mergeAndSave(
            diagramDoc,
            (doc) => activeFileAccess.openDoc(DIAGRAM_FILE_NAME, doc),
            (doc) => activeFileAccess.overwriteDiagramDoc(doc),
          );
        } else {
          await activeFileAccess.overwriteDiagramDoc(diagramDoc);
        }
        setSyncStatus("ok");
      } catch (e) {
        handleSyncError(e);
        console.error("Failed to sync diagram", e);
        // Try again even if nothing changes after this.
        if (activeThrottles.has(throttle)) throttle();
      } finally {
        setSaving((v) => ({ ...v, diagram: false }));
      }
    }, SYNC_THROTTLE_INTERVALS);
    return throttle;
  }, [activeFileAccess, workspaceType, handleSyncError, diagramDoc, detachedDocs, activeThrottles]);

  useEffect(() => {
    activeThrottles.add(saveDiagramUpdateThrottle);
    const unwatch = saveDiagramUpdateThrottle.watch((pending) => {
      setSavePending((val) => ({ ...val, diagram: pending }));
    });
    return () => {
      activeThrottles.delete(saveDiagramUpdateThrottle);
      saveDiagramUpdateThrottle.flush();
      unwatch();
      setSavePending((val) => ({ ...val, diagram: false }));
    };
  }, [saveDiagramUpdateThrottle, diagramDoc, activeThrottles]);

  useEffect(() => {
    // Updates from the room have to be saved as well, because others may not have access to this workspace.
    const fn = () => saveDiagramUpdateThrottle();

    diagramDoc.on("update", fn);
    return () => {
      diagramDoc.off("update", fn);
      saveDiagramUpdateThrottle.flush();
    };
  }, [saveDiagramUpdateThrottle, diagramDoc]);

  const saveSheetUpdateThrottle = useMemo(() => {
    const throttle = newLeveledThrottle(async (sheetId: string) => {
      setSaving((v) => ({ ...v, sheet: true }));
      try {
        if (detachedDocs.has(sheetDoc)) return;
        await sheetSaveQueue.run(sheetId, () =>
          workspaceType
            ? mergeAndSave(
                sheetDoc,
                (doc) => activeFileAccess.openSheet(sheetId, doc),
                (doc) => activeFileAccess.overwriteSheetDoc(sheetId, doc),
              )
            : activeFileAccess.overwriteSheetDoc(sheetId, sheetDoc),
        );
        sheetUpdateMerger.remove(sheetId, appliedUpdatesMap.get(sheetDoc) ?? []);
        setSyncStatus("ok");
      } catch (e) {
        console.error("Failed to sync sheet: ", sheetId, e);
        // The clean sheet is replacing this doc. The content must not be merged into it.
        if (detachedDocs.has(sheetDoc)) return;

        // This doc is discarded when another sheet opens. Let the merger save the content in that case.
        const previous = appliedUpdatesMap.get(sheetDoc) ?? [];
        const content = Y.encodeStateAsUpdate(sheetDoc);
        appliedUpdatesMap.set(sheetDoc, [content]);
        sheetUpdateMerger.add(sheetId, content);
        sheetUpdateMerger.remove(sheetId, previous);
        // The status is about the open sheet. The merger tells that others have pending changes.
        if (activeThrottles.has(throttle)) {
          handleSyncError(e);
          // Try again even if nothing changes after this.
          throttle(sheetId);
        }
      } finally {
        setSaving((v) => ({ ...v, sheet: false }));
      }
    }, SYNC_THROTTLE_INTERVALS);
    return throttle;
  }, [
    activeFileAccess,
    workspaceType,
    handleSyncError,
    sheetDoc,
    sheetSaveQueue,
    sheetUpdateMerger,
    appliedUpdatesMap,
    detachedDocs,
    activeThrottles,
  ]);

  const cleanSheet = useCallback(async () => {
    const sheetId = getSheetId(sheetDoc);
    if (!sheetId || sheetLoadFailed) return;
    // The current doc already has these updates. They aren't compatible with the clean one.
    sheetUpdateMerger.remove(sheetId, sheetUpdateMerger.get(sheetId));

    const nextSheetDoc = createSheetDoc(sheetId);
    const layerStore = newLayerStore({ ydoc: nextSheetDoc });
    const shapeStore = newShapeStore({ ydoc: nextSheetDoc });
    const documentStore = newDocumentStore({ ydoc: nextSheetDoc });

    layerStore.addEntities(sheetStores.layerStore.getEntities());
    shapeStore.addEntities(sheetStores.shapeStore.getEntities());
    Object.entries(sheetStores.documentStore.getDocMap()).forEach(([id, doc]) => {
      documentStore.addDoc(id, doc);
    });

    // The clean doc has all changes of the current one, and they must not be merged into each other.
    detachedDocs.add(sheetDoc);
    if (activeFileAccess.hasHandle()) {
      try {
        const saved = await sheetSaveQueue.run(sheetId, () =>
          activeFileAccess.overwriteSheetDoc(sheetId, nextSheetDoc, true),
        );
        if (!saved) throw new Error("The workspace isn't available.");
      } catch (e) {
        handleSyncError(e);
        console.error("Failed to save the clean sheet", e);
        // Keep the current doc, because the file still has its content.
        detachedDocs.delete(sheetDoc);
        saveSheetUpdateThrottle(sheetId);
        layerStore.dispose();
        shapeStore.dispose();
        documentStore.dispose();
        nextSheetDoc.destroy();
        return;
      }
    }

    const sheetProvider = newIndexeddbPersistence(sheetId, nextSheetDoc);
    await sheetProvider?.whenSynced;

    // Another sheet may have been requested while saving the clean one.
    if (sheetRequestRef.current?.sheetId !== sheetId) {
      await sheetProvider?.destroy();
      layerStore.dispose();
      shapeStore.dispose();
      documentStore.dispose();
      nextSheetDoc.destroy();
      return;
    }

    setDbProviderSheet(sheetProvider);
    setSheetDoc(nextSheetDoc);
    setSheetStores({ layerStore, shapeStore, documentStore });
  }, [
    activeFileAccess,
    handleSyncError,
    sheetDoc,
    sheetLoadFailed,
    sheetStores,
    sheetSaveQueue,
    sheetUpdateMerger,
    detachedDocs,
    saveSheetUpdateThrottle,
  ]);

  // Changes made by AI clients during this would be lost along with the previous doc.
  const [cleaning, setCleaning] = useState(false);
  const cleanCurrentSheet = useCallback(async () => {
    setCleaning(true);
    try {
      await cleanSheet();
    } finally {
      setCleaning(false);
    }
  }, [cleanSheet]);

  useEffect(() => {
    return () => {
      sheetUpdateMerger.hold(undefined);
      sheetUpdateMerger.flush();
    };
  }, [sheetUpdateMerger]);

  useEffect(() => {
    activeThrottles.add(saveSheetUpdateThrottle);
    const unwatch = saveSheetUpdateThrottle.watch((pending) => {
      setSavePending((val) => ({ ...val, sheet: pending }));
    });
    return () => {
      activeThrottles.delete(saveSheetUpdateThrottle);
      saveSheetUpdateThrottle.flush();
      unwatch();
      setSavePending((val) => ({ ...val, sheet: false }));
    };
  }, [saveSheetUpdateThrottle, sheetDoc, activeThrottles]);

  useEffect(() => {
    const fn = (update: Uint8Array) => {
      if (sheetLoadFailed) {
        // This doc lacks the content of the file. Only the update can be saved.
        sheetUpdateMerger.add(getSheetId(sheetDoc), update);
        return;
      }
      saveSheetUpdateThrottle(getSheetId(sheetDoc));
    };

    sheetDoc.on("update", fn);
    if (!sheetLoadFailed) {
      // Updates can remain when the file couldn't be loaded before.
      const updates = sheetUpdateMerger.get(getSheetId(sheetDoc));
      if (updates.length > 0) {
        appliedUpdatesMap.set(sheetDoc, updates);
        applyUpdates(sheetDoc, updates, HELD_UPDATE_ORIGIN);
        // Save the doc even if they don't change it now. They may depend on others that haven't arrived.
        saveSheetUpdateThrottle(getSheetId(sheetDoc));
      }
    }
    return () => {
      sheetDoc.off("update", fn);
      saveSheetUpdateThrottle.flush();
    };
  }, [saveSheetUpdateThrottle, sheetUpdateMerger, sheetDoc, sheetLoadFailed, appliedUpdatesMap]);

  useEffect(() => {
    return () => {
      diagramDoc.destroy();
    };
  }, [diagramDoc]);

  useEffect(() => {
    return () => {
      sheetDoc.destroy();
    };
  }, [sheetDoc]);

  useEffect(() => {
    return () => {
      dbProviderDiagram?.destroy();
    };
  }, [dbProviderDiagram]);

  useEffect(() => {
    return () => {
      dbProviderSheet?.destroy();
    };
  }, [dbProviderSheet]);

  useEffect(() => {
    return () => {
      undoManager?.destroy();
    };
  }, [undoManager]);

  useEffect(() => {
    return () => {
      aiUndoManager.destroy();
    };
  }, [aiUndoManager]);

  useEffect(() => {
    return () => {
      diagramStores.diagramStore.dispose();
      diagramStores.sheetStore.dispose();
    };
  }, [diagramStores]);

  useEffect(() => {
    return () => {
      sheetStores.layerStore.dispose();
      sheetStores.shapeStore.dispose();
      sheetStores.documentStore.dispose();
    };
  }, [sheetStores]);

  const flushSaveThrottles = useCallback(async () => {
    await saveDiagramUpdateThrottle.flush();
    await saveSheetUpdateThrottle.flush();
    await sheetUpdateMerger.flush();
    setSavePending({ diagram: saveDiagramUpdateThrottle.isPending(), sheet: saveSheetUpdateThrottle.isPending() });
    setSaving({ diagram: false, sheet: false });
  }, [saveDiagramUpdateThrottle, saveSheetUpdateThrottle, sheetUpdateMerger]);

  /**
   * Set "blank" true when the sheet has just been created and doesn't belong to the current workspace.
   */
  const initSheet = useCallback(
    async (sheetId: string, blank = false) => {
      const request = { sheetId };
      sheetRequestRef.current = request;
      sheetUpdateMerger.hold(sheetId);
      const isLatest = () => sheetRequestRef.current === request;

      // Flush save throttles on new sheet opens
      await flushSaveThrottles();
      // Saves that already started aren't covered by the flush. The sheet to open can be one of their targets.
      await sheetSaveQueue.settle();
      if (!isLatest()) return;

      let nextSheetDoc = createSheetDoc(sheetId);
      let failed = false;

      if (!blank && activeFileAccess.hasHandle()) {
        setReady(false);
        try {
          await activeFileAccess.openSheet(sheetId, nextSheetDoc);
          setSyncStatus("ok");
          if (workspaceType) {
            await clearIndexeddbPersistence(sheetId);
          }
        } catch (e) {
          failed = true;
          handleSyncError(e);
          console.error("Failed to load local sheet: ", sheetId, e);
          // The file may have been applied halfway.
          nextSheetDoc.destroy();
          nextSheetDoc = createSheetDoc(sheetId);
        }
        setReady(true);
      }

      const sheetProvider = newIndexeddbPersistence(sheetId, nextSheetDoc);
      await sheetProvider?.whenSynced;
      if (!isLatest()) {
        await sheetProvider?.destroy();
        nextSheetDoc.destroy();
        return;
      }

      // Let the user try to open it again.
      if (failed) {
        sheetRequestRef.current = undefined;
        sheetUpdateMerger.hold(undefined);
      }
      setSheetLoadFailed(failed);
      sheetToSyncRef.current = nextSheetDoc;
      setDbProviderSheet(sheetProvider);
      setSheetDoc(nextSheetDoc);
      setSheetStores({
        layerStore: newLayerStore({ ydoc: nextSheetDoc }),
        shapeStore: newShapeStore({ ydoc: nextSheetDoc }),
        documentStore: newDocumentStore({ ydoc: nextSheetDoc }),
      });
    },
    [activeFileAccess, handleSyncError, flushSaveThrottles, workspaceType, sheetSaveQueue, sheetUpdateMerger],
  );

  /**
   * Unlike "initSheet", this does nothing when the sheet is already open or being opened.
   * Loading the open sheet again could discard changes made in the meantime.
   */
  const openSheet = useCallback(
    async (sheetId: string) => {
      if (sheetRequestRef.current?.sheetId === sheetId) return;
      await initSheet(sheetId);
    },
    [initSheet],
  );

  const retryOpenSheet = useCallback(() => openSheet(getSheetId(sheetDoc)), [openSheet, sheetDoc]);

  const initDiagram = useCallback(
    async (diagramUpdate?: Uint8Array) => {
      setReady(false);
      const nextDiagramDoc = new Y.Doc();
      if (diagramUpdate) {
        Y.applyUpdate(nextDiagramDoc, diagramUpdate);
      }

      const diagramStore = newDiagramStore({ ydoc: nextDiagramDoc });
      const provider = newIndexeddbPersistence(INDEXEDDB_DIAGRAM_KEY, nextDiagramDoc);
      await provider?.whenSynced;

      // Received one should stay as it is. Others would never get this change, and couldn't apply later ones depending on it.
      if (!diagramStore.getEntity().id && !diagramUpdate) {
        createInitialDiagram(diagramStore, generateUuid);
      }

      if (!nextDiagramDoc.meta?.diagramId) {
        nextDiagramDoc.meta ??= {};
        nextDiagramDoc.meta.diagramId = diagramStore.getEntity().id;
      }

      const sheetStore = newSheetStore({ ydoc: nextDiagramDoc });
      if (sheetStore.getEntities().length === 0) {
        createInitialSheet(sheetStore, generateUuid);
      }

      sheetStore.selectSheet(getSheetIdFromQuery());
      const sheet = sheetStore.getSelectedSheet()!;
      // The received diagram doesn't belong to the current workspace.
      await initSheet(sheet.id, !!workspaceType && !!diagramUpdate);

      setDbProviderDiagram(provider);
      setDiagramDoc(nextDiagramDoc);
      setDiagramStores({ diagramStore, sheetStore });
      setReady(true);
    },
    [generateUuid, initSheet, workspaceType],
  );

  const openDiagramFromWorkspace = useCallback(async (): Promise<boolean> => {
    await flushSaveThrottles();
    setReady(false);
    // Updates from the room can still arrive, but current docs don't belong to the workspace to open.
    detachedDocs.add(diagramDoc).add(sheetDoc);
    const reattach = async () => {
      // Pending saves would target the workspace that couldn't be opened.
      saveDiagramUpdateThrottle.clear();
      saveSheetUpdateThrottle.clear();
      detachedDocs.delete(diagramDoc);
      detachedDocs.delete(sheetDoc);
      // Keep updates that arrived in the meantime, because the app goes back to having no workspace.
      await fileInMemoryAccess.overwriteDiagramDoc(diagramDoc);
      if (!sheetLoadFailed) await fileInMemoryAccess.overwriteSheetDoc(getSheetId(sheetDoc), sheetDoc);
    };
    const nextDiagramDoc = new Y.Doc();
    try {
      const result = await activeFileAccess.openDiagram(nextDiagramDoc);
      setSyncStatus("ok");
      if (!result) {
        await reattach();
        setReady(true);
        return false;
      }
    } catch (e) {
      handleSyncError(e);
      console.error("Failed to open diagram", e);
      await reattach();
      setReady(true);
      return false;
    }

    closeWSClient();
    await clearIndexeddbPersistenceAll();

    const provider = newIndexeddbPersistence(INDEXEDDB_DIAGRAM_KEY, nextDiagramDoc);
    await provider?.whenSynced;
    const diagramStore = newDiagramStore({ ydoc: nextDiagramDoc });

    const sheetStore = newSheetStore({ ydoc: nextDiagramDoc });
    const noSheet = sheetStore.getEntities().length === 0;
    const noId = !diagramStore.getEntity().id;
    if (noSheet || noId) {
      if (noSheet) createInitialSheet(sheetStore, generateUuid);
      if (noId) {
        // Diagrams without IDs can't be told from each other in the room.
        // Derive it from the sheet, so that everyone opening the same workspace gets the same one.
        createInitialDiagram(diagramStore, () => sheetStore.getEntities()[0].id);
      }
      try {
        // Need to save the diagram having new sheet or ID.
        await mergeAndSave(
          nextDiagramDoc,
          (doc) => activeFileAccess.openDoc(DIAGRAM_FILE_NAME, doc),
          (doc) => activeFileAccess.overwriteDiagramDoc(doc),
        );
        setSyncStatus("ok");
      } catch (e) {
        handleSyncError(e);
        console.error("Failed to sync diagram", e);
      }
    }

    sheetStore.selectSheet(getSheetIdFromQuery());
    const sheet = sheetStore.getSelectedSheet()!;
    await initSheet(sheet.id);

    setDbProviderDiagram(provider);
    setDiagramDoc(nextDiagramDoc);
    setDiagramStores({ diagramStore, sheetStore });
    setReady(true);
    return true;
  }, [
    generateUuid,
    activeFileAccess,
    handleSyncError,
    initSheet,
    flushSaveThrottles,
    diagramDoc,
    sheetDoc,
    sheetLoadFailed,
    detachedDocs,
    fileInMemoryAccess,
    saveDiagramUpdateThrottle,
    saveSheetUpdateThrottle,
  ]);

  const clearDiagram = useCallback(async () => {
    await flushSaveThrottles();
    closeWSClient();
    disconnectFileAccessGracefully(activeFileAccess);
    setReady(false);
    await clearIndexeddbPersistenceAll();

    const nextDiagramDoc = new Y.Doc();
    const provider = newIndexeddbPersistence(INDEXEDDB_DIAGRAM_KEY, nextDiagramDoc);
    await provider?.whenSynced;
    const diagramStore = newDiagramStore({ ydoc: nextDiagramDoc });

    if (!diagramStore.getEntity().id) {
      createInitialDiagram(diagramStore, generateUuid);
    }

    const sheetStore = newSheetStore({ ydoc: nextDiagramDoc });
    if (sheetStore.getEntities().length === 0) {
      createInitialSheet(sheetStore, generateUuid);
    }

    const sheet = sheetStore.getSelectedSheet()!;
    await initSheet(sheet.id, true);

    setDbProviderDiagram(provider);
    setDiagramDoc(nextDiagramDoc);
    setDiagramStores({ diagramStore, sheetStore });
    setReady(true);
  }, [generateUuid, activeFileAccess, initSheet, flushSaveThrottles]);

  const openRemoteDiagram = useCallback(
    async (diagramUpdate?: Uint8Array) => {
      if (
        workspaceType ||
        diagramStores.sheetStore.getEntities().length > 1 ||
        sheetStores.shapeStore.getEntities().length > 0
      ) {
        try {
          const res = confirm(i18n.t("realtime.open_remote_diagram_confirm"));
          if (!res) {
            // Changes in the room are for the other diagram.
            closeWSClient();
            return;
          }
        } catch {
          // Ignore confirmation error
        }
      }

      // Saving can take a while. Changes made in the meantime have to be saved as well.
      setReady(false);
      await flushSaveThrottles();
      // Saves that already started aren't covered by the flush. When they fail, their changes have to be kept before detaching.
      await sheetSaveQueue.settle();
      await flushSaveThrottles();
      detachedDocs.add(diagramDoc).add(sheetDoc);
      disconnectFileAccessGracefully(activeFileAccess);
      if (workspaceType) {
        // Close the current workspace. Otherwise, the remote diagram would be saved to its files.
        setWorkspaceType("");
        // The previous one may still have the content from before the workspace was opened.
        setFileInMemoryAccess(newFileInMemoryAccess());
      }
      initDiagram(diagramUpdate);
    },
    [
      initDiagram,
      flushSaveThrottles,
      sheetSaveQueue,
      activeFileAccess,
      workspaceType,
      diagramDoc,
      sheetDoc,
      detachedDocs,
      diagramStores,
      sheetStores,
    ],
  );

  /**
   * This method is intended for the case that no workspace opens yet.
   * => Not intended for duplicating current workspace to other place.
   *
   * When the target workspace is empty, save current diagram there.
   * When the target workspace has data, merge current diagram to it and save merged diagram there.
   *
   * The workspace opens only after everything is saved there.
   * When this throws an error, current diagram stays as it is and files in the workspace don't lose their content.
   * Returns false when no workspace is chosen.
   */
  const saveToWorkspace = useCallback(
    async (nextWorkspaceType: string): Promise<boolean> => {
      if (!(await fileAccess.openDirectory())) return false;

      const sheetRequest = sheetRequestRef.current;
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

      let sheetUpdate: Uint8Array | undefined;
      let diagramUpdate: Uint8Array;
      updatesDuringSaveRef.current = [];
      try {
        await flushSaveThrottles();
        await sheetSaveQueue.settle();

        // Load all files before saving any of them, so that no content changes when some of them are unavailable.
        const savedDiagram = await loadFile((doc) => fileAccess.openDoc(DIAGRAM_FILE_NAME, doc));
        const savedSheets = new Map<string, Y.Doc>();
        for (const { id } of diagramStores.sheetStore.getEntities()) {
          savedSheets.set(id, await loadFile((doc) => fileAccess.openSheet(id, doc)));
        }

        // Merge and save all sheets
        for (const [id, doc] of savedSheets) {
          if (id === getSheetId(sheetDoc)) {
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(sheetDoc));
          } else {
            await fileInMemoryAccess.openSheet(id, doc);
          }
          assertSaved(await fileAccess.overwriteSheetDoc(id, doc));
        }

        // Merge and save the diagram
        Y.applyUpdate(savedDiagram, Y.encodeStateAsUpdate(diagramDoc));
        // Keep the current ID, because others in the room refer to it.
        const diagramId = diagramDoc.meta?.diagramId;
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

        // Docs in this scope are no longer open. The ones open now haven't been merged.
        if (sheetRequestRef.current !== sheetRequest) throw new Error("Another sheet has opened");

        const savedSheet = savedSheets.get(getSheetId(sheetDoc));
        sheetUpdate = savedSheet && Y.encodeStateAsUpdate(savedSheet);
        diagramUpdate = Y.encodeStateAsUpdate(savedDiagram);
      } catch (e) {
        updatesDuringSaveRef.current = undefined;
        throw e;
      } finally {
        docs.forEach((doc) => doc.destroy());
      }

      // The workspace has to be active before the docs change.
      // Merging the diagram can select another sheet, and it should be loaded from the workspace.
      flushSync(() => {
        setSyncStatus("ok");
        setFileInMemoryAccess(newFileInMemoryAccess());
        setWorkspaceType(nextWorkspaceType);
      });
      // Errors of observers shouldn't interrupt this, otherwise docs that aren't merged would be saved to the workspace.
      if (sheetUpdate) applyUpdates(sheetDoc, [sheetUpdate], WORKSPACE_MERGE_ORIGIN);
      applyUpdates(diagramDoc, [diagramUpdate], WORKSPACE_MERGE_ORIGIN);
      return true;
    },
    [flushSaveThrottles, sheetSaveQueue, fileInMemoryAccess, fileAccess, diagramDoc, sheetDoc, diagramStores],
  );

  // Changes made while saving to the workspace may not be in its files yet.
  useEffect(() => {
    const updates = updatesDuringSaveRef.current;
    if (!workspaceType || !updates) return;

    updatesDuringSaveRef.current = undefined;
    updates.forEach(({ sheetId, update }) => sheetUpdateMerger.add(sheetId, update));
    saveSheetUpdateThrottle(getSheetId(sheetDoc));
    saveDiagramUpdateThrottle();
  }, [workspaceType, sheetUpdateMerger, saveSheetUpdateThrottle, saveDiagramUpdateThrottle, sheetDoc]);

  const saveReceivedSheetUpdate = useCallback(
    (sheetId: string, update: Uint8Array) => {
      // Others can be in another diagram right after joining the room. Its sheets don't belong to the workspace.
      if (detachedDocs.has(diagramDoc) || !diagramStores.sheetStore.getEntity(sheetId)) return;

      updatesDuringSaveRef.current?.push({ sheetId, update });
      sheetUpdateMerger.add(sheetId, update);
    },
    [sheetUpdateMerger, detachedDocs, diagramDoc, diagramStores],
  );

  useEffect(() => {
    const bc = newWSChannel({
      roomId: "test",
      diagramDoc,
      sheetDoc,
      sheetLoadFailed,
      skipDiagramSave: () => saveDiagramUpdateThrottle.clear(true),
      skipSheetSave: () => saveSheetUpdateThrottle.clear(true),
      loadSheet: loadIndependentSheet,
      openDiagram: openRemoteDiagram,
      saveSheet: saveReceivedSheetUpdate,
      assetAPI,
    });
    return () => {
      bc.close();
    };
  }, [
    diagramDoc,
    sheetDoc,
    sheetLoadFailed,
    saveDiagramUpdateThrottle,
    saveSheetUpdateThrottle,
    loadIndependentSheet,
    openRemoteDiagram,
    saveReceivedSheetUpdate,
    assetAPI,
  ]);

  // This has to be after binding the channel to the doc. Otherwise, the response could arrive before that and be lost.
  useEffect(() => {
    if (sheetToSyncRef.current !== sheetDoc) return;

    sheetToSyncRef.current = undefined;
    requestSheetSync(getSheetId(sheetDoc), Y.encodeStateAsUpdate(sheetDoc));
  }, [sheetDoc]);

  useEffect(() => {
    return setRemoteMcpTarget({
      diagramDoc,
      sheetDoc,
      ready: ready && !cleaning,
      loadFailed: sheetLoadFailed,
      loadSheet: async (sheetId) => {
        const doc = await loadIndependentSheet(sheetId);
        // The file doesn't have these yet.
        sheetUpdateMerger.get(sheetId).forEach((update) => Y.applyUpdate(doc, update));
        return doc;
      },
      assetAPI,
    });
  }, [diagramDoc, sheetDoc, ready, cleaning, sheetLoadFailed, loadIndependentSheet, sheetUpdateMerger, assetAPI]);

  useEffect(() => {
    postConnectionInfo(!!workspaceType);
  }, [workspaceType]);

  return {
    workspaceType,
    setWorkspaceType,
    openSheet,
    sheetLoadFailed,
    retryOpenSheet,
    cleanCurrentSheet,
    initDiagram,
    openDiagramFromWorkspace,
    clearDiagram,
    undoManager,
    aiUndoManager,
    ready,
    savePending,
    mergePending,
    saveToWorkspace,
    flushSaveThrottles,
    ...diagramStores,
    ...sheetStores,

    assetAPI,
    syncStatus,
    saving,
  };
}

async function clearIndexeddbPersistence(name: string) {
  const tmpDoc = new Y.Doc();
  const tmpProvider = newIndexeddbPersistence(name, tmpDoc);
  await tmpProvider?.clearData();
  await tmpProvider?.destroy();
  tmpDoc.destroy();
}

async function clearIndexeddbPersistenceAll() {
  const databases = await indexedDB.databases();
  databases.forEach((db) => {
    if (db.name) {
      indexedDB.deleteDatabase(db.name);
    }
  });
}

async function saveIndexeddbPersistence(sheetId: string, sheetDoc: Y.Doc) {
  const sheetProvider = newIndexeddbPersistence(sheetId, sheetDoc);
  await sheetProvider?.whenSynced;
  sheetProvider?.destroy();
}

function createInitialDiagram(diagramStore: DiagramStore, generateUuid: () => string) {
  diagramStore.patchEntity({ id: generateUuid(), findex: generateKeyBetween(null, null) });
}

function createInitialSheet(sheetStore: SheetStore, generateUuid: () => string) {
  const sheetId = generateUuid();
  sheetStore.addEntity({
    id: sheetId,
    findex: generateKeyBetween(null, null),
    name: "New Sheet",
    bgcolor: COLORS.GRAY_1,
  });
  sheetStore.selectSheet(sheetId);
}

function newIndexeddbPersistence(key: string, doc: Y.Doc): IndexeddbPersistence | undefined {
  return !indexedDBMode ? undefined : new IndexeddbPersistence(key, doc);
}

function createSheetDoc(sheetId: string): Y.Doc {
  const nextSheetDoc = new Y.Doc();
  // Attach sheet id
  // => the doc doens't always refer to selected sheet in the store during swiching sheets.
  nextSheetDoc.meta = { sheetId };
  return nextSheetDoc;
}

function getSheetId(sheetDoc: Y.Doc): string {
  return sheetDoc.meta?.sheetId;
}

/**
 * Keeps the content of the file that the doc doesn't have, such as changes saved by others.
 * When the file can't be loaded, this throws an error without saving it.
 */
async function mergeAndSave(
  srcDoc: Y.Doc,
  load: (doc: Y.Doc) => Promise<true | undefined>,
  save: (doc: Y.Doc) => Promise<true | undefined>,
): Promise<true> {
  const doc = new Y.Doc();
  try {
    if (!(await load(doc))) throw new Error("The workspace isn't available.");
    const current = Y.encodeStateAsUpdate(doc);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(srcDoc));
    const merged = Y.encodeStateAsUpdate(doc);
    // Someone else may have already saved the same content.
    if (merged.length === current.length && merged.every((v, i) => v === current[i])) return true;
    if (!(await save(doc))) throw new Error("The workspace isn't available.");
    return true;
  } finally {
    doc.destroy();
  }
}

// Delay certain seconds until disconnecting.
// This would give enough time for remained file access such as sheet thumbnail creation.
// Note: Disconnecting isn't essential for current workspace platforms: File System, Google Drive.
// The one in memory is still used after this, so delaying would clear data of the next diagram.
function disconnectFileAccessGracefully(fileAccess: FileAccess) {
  if (fileAccess.name === "file-in-memory") {
    fileAccess.disconnect();
    return;
  }

  setTimeout(() => {
    fileAccess.disconnect();
  }, 1000 * 60);
}
