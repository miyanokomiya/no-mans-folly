import * as Y from "yjs";
import { DiagramStore } from "../../stores/diagram";
import { newSheetStore, SheetStore } from "../../stores/sheets";
import { DIAGRAM_FILE_NAME, FileAccess } from "../../utils/fileAccess";
import { COLORS } from "../../utils/color";
import { generateKeyBetween } from "../../utils/findex";
import { getSheetIdFromQuery } from "../../utils/route";
import { newKeyedQueue } from "../../utils/stateful/keyedQueue";
import { newCallback } from "../../utils/stateful/reactives";
import { hasPendingUpdates, isApplicable, isIncomplete } from "../../utils/yjs";
import { i18n } from "../../i18n";
import { AssetAPI, newFileAssetAPI } from "../assetAPI";
import { DocSaver, mergeAndSave, newDocSaver } from "../docSaver";
import { newFileInMemoryAccess } from "../fileInMemoryAccess";
import { newOpenDiagram, newOpenSheet, OpenDiagram, OpenSheet } from "../openDocs";
import { LOCAL_MCP_UPDATE_ORIGIN } from "../realtime/localMcp";
import { newLocalMcpUndoManager } from "../realtime/localMcpUndo";
import { newLocalMcpUndoKeeper } from "../realtime/localMcpUndoKeeper";
import { setRemoteMcpTarget } from "../realtime/remoteMcpTarget";
import {
  closeWSClient,
  hasRoomPeers,
  newWSChannel,
  postConnectionInfo,
  postUnopenedSheetUpdate,
  requestSheetSync,
  resetSyncedSheets,
  shouldSyncSheetWithRoom,
  syncSheetWithRoom,
  websocketCallback,
} from "../realtime/websocketChannel";
import { newSheetSaveQueue } from "../sheetSaveQueue";
import { applyUpdates, newSheetUpdateMerger } from "../sheetUpdateMerger";
import {
  clearIndexeddbPersistence,
  clearIndexeddbPersistenceAll,
  INDEXEDDB_DIAGRAM_KEY,
  newIndexeddbPersistence,
  saveIndexeddbPersistence,
} from "./indexeddb";
import { mergeIntoWorkspace } from "./mergeIntoWorkspace";

// This has to be different from external ones so that the updates are saved.
const HELD_UPDATE_ORIGIN = "held-update";
// This isn't a target of undo, unlike updates having no origin.
const WORKSPACE_MERGE_ORIGIN = "workspace-merge";
const SYNC_THROTTLE_INTERVALS = [5000, 20000, 40000, 60000];
// AI clients shouldn't wait for slow storages forever.
const AI_LOAD_TIMEOUT = 10000;
const AI_SAVE_TIMEOUT = 10000;

type SyncStatus = "ok" | "autherror" | "unknownerror";

/** Where docs are loaded from and saved to. This is replaced as a whole when the workspace changes. */
type Storage = {
  /** Empty refers to "file-in-memory" that is the default when no workspace opens */
  workspaceType: string;
  fileAccess: FileAccess;
};

type UndoManagers = { undoManager: Y.UndoManager; aiUndoManager: Y.UndoManager };

export type WorkspaceSessionState = UndoManagers & {
  workspaceType: string;
  assetAPI: AssetAPI;
  diagram: OpenDiagram;
  sheet: OpenSheet;
  ready: boolean;
  /** Changes made by AI clients during this would be lost along with the previous doc. */
  cleaning: boolean;
  savePending: { diagram: boolean; sheet: boolean };
  /** True while changes of sheets that aren't open haven't been saved. */
  mergePending: boolean;
  saving: { diagram: boolean; sheet: boolean };
  /** The number of files of deleted sheets that are being deleted. */
  deletingFileCount: number;
  syncStatus: SyncStatus;
  /** Sheets that AI clients changed and the user hasn't opened since then. */
  aiChangedSheetIds: ReadonlySet<string>;
};

/**
 * Opens, saves and closes the diagram and its sheets, and connects them to the realtime room.
 * This doesn't depend on React. Changes of the state are told by "watch".
 */
export function newWorkspaceSession({ generateUuid }: { generateUuid: () => string }) {
  const callback = newCallback();
  let fileInMemoryAccess = newFileInMemoryAccess();
  let storage: Storage = { workspaceType: "", fileAccess: fileInMemoryAccess };
  // Where the content of open docs can be loaded from. This stays the previous one while a workspace is being opened.
  let readableStorage = storage;

  let state: WorkspaceSessionState = (() => {
    const sheet = newOpenSheet(new Y.Doc());
    return {
      workspaceType: storage.workspaceType,
      assetAPI: newFileAssetAPI(storage.fileAccess),
      diagram: newOpenDiagram(new Y.Doc()),
      sheet,
      ...newUndoManagers(sheet),
      ready: false,
      cleaning: false,
      savePending: { diagram: false, sheet: false },
      mergePending: false,
      saving: { diagram: false, sheet: false },
      deletingFileCount: 0,
      syncStatus: "ok",
      aiChangedSheetIds: new Set(),
    };
  })();

  // The latest sheet requested to open. Older requests in progress should be discarded.
  let sheetRequest: { sheetId: string } | undefined;
  // Updates of sheets that aren't open, received while the diagram is being saved to a workspace.
  let updatesDuringSave: { sheetId: string; update: Uint8Array }[] | undefined;
  // Different processes can save the same sheet.
  const sheetSaveQueue = newSheetSaveQueue();
  const aiEditQueue = newKeyedQueue();
  // Histories of AI edits on sheets that aren't open.
  const aiUndoKeeper = newLocalMcpUndoKeeper();
  // Sheets of the current diagram that AI clients have edited while they weren't open.
  const aiEditedSheetIds = new Set<string>();
  // Sheets of the current diagram that AI clients have created in this tab.
  const newSheetIds = new Set<string>();
  // Docs that shouldn't be saved anymore, because they're being replaced and may not belong to the current workspace.
  const detachedDocs = new WeakSet<Y.Doc>();
  // Updates of the merger that were applied to the doc. They have to be kept in the merger until the doc is saved.
  const appliedUpdatesMap = new WeakMap<Y.Doc, Uint8Array[]>();
  // Mergers of previous workspaces can still have changes to save.
  const pendingMergers = new Set<object>();

  let sheetUpdateMerger = createSheetUpdateMerger();
  // This belongs to "readableStorage", and can still have changes to save while a workspace is being opened.
  let readableMerger = sheetUpdateMerger;
  let diagramSaver = createDiagramSaver();
  let sheetSaver = createSheetSaver();

  let started = false;
  let stopDiagram = noop;
  let stopSheet = noop;
  let stopChannel = noop;
  let stopRemoteMcp = noop;

  /**
   * Patches the state without affecting how docs are saved. Use "replace" for docs and the storage.
   */
  function patchState(patch: Partial<Omit<WorkspaceSessionState, "diagram" | "sheet" | "workspaceType">>) {
    const previous = state;
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    if (keys.every((key) => previous[key] === patch[key])) return;

    state = { ...state, ...patch };
    if (previous.ready !== state.ready || previous.cleaning !== state.cleaning) connectRemoteMcp();
    callback.dispatch();
  }

  function setProgress(key: "savePending" | "saving", target: "diagram" | "sheet", value: boolean) {
    if (state[key][target] === value) return;
    patchState({ [key]: { ...state[key], [target]: value } });
  }

  /**
   * Replaces any of the storage, the diagram and the sheet at once.
   * Everything depending on them is stopped before that, and started again for new ones.
   * Set "opening" true when the storage can't be read yet. "readableStorage" has to be updated once it can be.
   */
  function replace(
    next: { storage?: Storage; diagram?: OpenDiagram; sheet?: OpenSheet },
    patch: { syncStatus?: SyncStatus } = {},
    opening = false,
  ) {
    const previous = state;
    const couldHost = !!readableStorage.workspaceType;
    const diagramChanged = !!next.storage || !!next.diagram;
    const sheetChanged = !!next.storage || !!next.sheet;

    if (started) {
      stopRemoteMcp();
      stopChannel();
      if (diagramChanged) stopDiagram();
      if (next.storage) stopMerger();
      if (sheetChanged) stopSheet();
    }

    if (next.storage) {
      storage = next.storage;
      sheetUpdateMerger = createSheetUpdateMerger();
      if (!opening) switchReadableStorage();
    }
    state = {
      ...state,
      ...patch,
      ...(next.storage
        ? { workspaceType: storage.workspaceType, assetAPI: newFileAssetAPI(storage.fileAccess) }
        : undefined),
      ...(next.diagram ? { diagram: next.diagram } : undefined),
      ...(next.sheet
        ? { sheet: next.sheet, ...newUndoManagers(next.sheet, aiUndoKeeper.take(next.sheet.doc)) }
        : undefined),
    };
    if (next.diagram) {
      state.aiChangedSheetIds = new Set();
      aiEditedSheetIds.clear();
      newSheetIds.clear();
    } else if (next.sheet && !next.sheet.loadFailed) {
      const ids = new Set(state.aiChangedSheetIds);
      if (ids.delete(getSheetId(next.sheet.doc))) state.aiChangedSheetIds = ids;
    }
    if (diagramChanged) diagramSaver = createDiagramSaver();
    if (sheetChanged) sheetSaver = createSheetSaver();

    if (started) {
      if (diagramChanged) startDiagram();
      if (sheetChanged) startSheet();
      startChannel();
      connectRemoteMcp();
      const canHost = !!readableStorage.workspaceType;
      if (couldHost !== canHost) postConnectionInfo(canHost);
    }
    callback.dispatch();

    // Dispose previous ones after telling that they've been replaced.
    if (next.sheet) {
      previous.undoManager.destroy();
      previous.aiUndoManager.destroy();
      previous.sheet.dispose();
    }
    if (next.diagram) {
      aiUndoKeeper.clear();
      previous.diagram.dispose();
    }
  }

  function switchReadableStorage() {
    // Save changes before sheets are loaded from the next one.
    readableMerger.flush();
    readableStorage = storage;
    readableMerger = sheetUpdateMerger;
  }

  /**
   * Starts saving and synchronizing docs until the returned function is called. It can be called again after that.
   */
  function start(): () => void {
    started = true;
    startDiagram();
    startSheet();
    startChannel();
    connectRemoteMcp();
    postConnectionInfo(!!readableStorage.workspaceType);
    const unwatchRoom = websocketCallback.bind(syncAiChangesWithRoom);

    return () => {
      started = false;
      unwatchRoom();
      stopRemoteMcp();
      stopChannel();
      stopDiagram();
      stopMerger();
      stopSheet();
    };
  }

  function handleSyncError(e: any) {
    patchState({ syncStatus: "status" in e && e.status === 401 ? "autherror" : "unknownerror" });
  }

  function createSheetUpdateMerger() {
    const key = {};
    return newSheetUpdateMerger({
      fileAccess: storage.fileAccess,
      intervals: SYNC_THROTTLE_INTERVALS,
      saveQueue: sheetSaveQueue,
      onSaved: saveIndexeddbPersistence,
      onPendingChange: (pending) => {
        if (pending) {
          pendingMergers.add(key);
        } else {
          pendingMergers.delete(key);
        }
        patchState({ mergePending: pendingMergers.size > 0 });
      },
    });
  }

  function stopMerger() {
    sheetUpdateMerger.hold(undefined);
    sheetUpdateMerger.flush();
  }

  function createDiagramSaver(): DocSaver {
    const { workspaceType, fileAccess } = storage;
    const { doc: diagramDoc } = state.diagram;
    return newDocSaver({
      doc: diagramDoc,
      intervals: SYNC_THROTTLE_INTERVALS,
      load: workspaceType ? (doc) => fileAccess.openDoc(DIAGRAM_FILE_NAME, doc) : undefined,
      save: (doc) => fileAccess.overwriteDiagramDoc(doc),
      isDetached: () => detachedDocs.has(diagramDoc),
      onSavingChange: (saving) => setProgress("saving", "diagram", saving),
      onSaved: () => patchState({ syncStatus: "ok" }),
      onFailed: (e) => {
        handleSyncError(e);
        console.error("Failed to sync diagram", e);
      },
    });
  }

  function startDiagram() {
    const saver = diagramSaver;
    const { doc } = state.diagram;
    const stopSaver = saver.start((pending) => setProgress("savePending", "diagram", pending));
    // Updates from the room have to be saved as well, because others may not have access to this workspace.
    const onUpdate = () => saver.schedule();
    doc.on("update", onUpdate);

    stopDiagram = () => {
      stopDiagram = noop;
      doc.off("update", onUpdate);
      stopSaver();
    };
  }

  function createSheetSaver(): DocSaver {
    const { workspaceType, fileAccess } = storage;
    const { doc: sheetDoc } = state.sheet;
    const sheetId = getSheetId(sheetDoc);
    const merger = sheetUpdateMerger;
    return newDocSaver({
      doc: sheetDoc,
      intervals: SYNC_THROTTLE_INTERVALS,
      load: workspaceType ? (doc) => fileAccess.openSheet(sheetId, doc) : undefined,
      save: (doc) => fileAccess.overwriteSheetDoc(sheetId, doc),
      run: (fn) => sheetSaveQueue.run(sheetId, fn),
      isDetached: () => detachedDocs.has(sheetDoc),
      onSavingChange: (saving) => setProgress("saving", "sheet", saving),
      onSaved: () => {
        merger.remove(sheetId, appliedUpdatesMap.get(sheetDoc) ?? []);
        patchState({ syncStatus: "ok" });
      },
      onFailed: (e, active) => {
        console.error("Failed to sync sheet: ", sheetId, e);
        // The clean sheet is replacing this doc. The content must not be merged into it.
        if (detachedDocs.has(sheetDoc)) return;

        // This doc is discarded when another sheet opens. Let the merger save the content in that case.
        const previous = appliedUpdatesMap.get(sheetDoc) ?? [];
        const content = Y.encodeStateAsUpdate(sheetDoc);
        appliedUpdatesMap.set(sheetDoc, [content]);
        merger.add(sheetId, content);
        merger.remove(sheetId, previous);
        // The status is about the open sheet. The merger tells that others have pending changes.
        if (active) handleSyncError(e);
      },
    });
  }

  function startSheet() {
    const saver = sheetSaver;
    const merger = sheetUpdateMerger;
    const { doc, loadFailed } = state.sheet;
    const sheetId = getSheetId(doc);
    const stopSaver = saver.start((pending) => setProgress("savePending", "sheet", pending));
    const onUpdate = (update: Uint8Array) => {
      if (loadFailed) {
        // This doc lacks the content of the file. Only the update can be saved.
        merger.add(sheetId, update);
        return;
      }
      saver.schedule();
    };
    doc.on("update", onUpdate);

    stopSheet = () => {
      stopSheet = noop;
      doc.off("update", onUpdate);
      stopSaver();
    };

    if (loadFailed) return;
    // Updates can remain when the file couldn't be loaded before.
    const updates = merger.get(sheetId);
    if (updates.length > 0) {
      appliedUpdatesMap.set(doc, updates);
      applyUpdates(doc, updates, HELD_UPDATE_ORIGIN);
      // Save the doc even if they don't change it now. They may depend on others that haven't arrived.
      saver.schedule();
    }
  }

  function startChannel() {
    const { diagram, sheet } = state;
    const merger = sheetUpdateMerger;
    const channel = newWSChannel({
      roomId: "test",
      diagramDoc: diagram.doc,
      sheetDoc: sheet.doc,
      sheetLoadFailed: sheet.loadFailed,
      loadSheet: getLatestSheetLoader(),
      openDiagram: openRemoteDiagram,
      saveSheet: (sheetId, update) => {
        // Others can be in another diagram right after joining the room. Its sheets don't belong to the workspace.
        if (!diagram.stores.sheetStore.getEntity(sheetId)) return;
        if (readableStorage !== storage) {
          // The sheet belongs to the previous storage while a workspace is being opened.
          readableMerger.add(sheetId, update);
          return;
        }
        if (detachedDocs.has(diagram.doc)) return;

        updatesDuringSave?.push({ sheetId, update });
        merger.add(sheetId, update);
      },
      assetAPI: newFileAssetAPI(readableStorage.fileAccess),
    });
    stopChannel = () => {
      stopChannel = noop;
      channel.close();
    };
  }

  function connectRemoteMcp() {
    if (!started) return;

    stopRemoteMcp();
    const { diagram, sheet, ready, cleaning, assetAPI } = state;
    const unset = setRemoteMcpTarget({
      diagramDoc: diagram.doc,
      sheetDoc: sheet.doc,
      ready: ready && !cleaning,
      loadFailed: sheet.loadFailed,
      loadSheet: getSharedSheetLoader(),
      updateUnopenedSheet: updateUnopenedSheetByAI,
      markSheetAsNew: (sheetId) => newSheetIds.add(sheetId),
      assetAPI,
    });
    stopRemoteMcp = () => {
      stopRemoteMcp = noop;
      unset();
    };
  }

  /** Loaded sheets have changes that aren't saved yet as well. */
  function getLatestSheetLoader() {
    // The previous one has changes received while a workspace is being opened.
    const mergers = Array.from(new Set([readableMerger, sheetUpdateMerger]));
    const getUpdates = (sheetId: string) => mergers.flatMap((merger) => merger.get(sheetId));
    const loadIndependentSheet = getIndependentSheetLoader();
    return async (sheetId: string): Promise<Y.Doc> => {
      // The file may not have these yet. They can be saved and removed from the merger while the file is being read.
      const updates = getUpdates(sheetId);
      const doc = await loadIndependentSheet(sheetId);
      applyUpdates(doc, Array.from(new Set([...updates, ...getUpdates(sheetId)])));
      return doc;
    };
  }

  /** Members having no workspace may not have sheets that they've never opened. */
  function lacksContentInRoom(sheetId: string, doc: Y.Doc): boolean {
    if (readableStorage.workspaceType || !hasRoomPeers()) return false;
    // Sheets created in this tab can be just blank.
    return newSheetIds.has(sheetId) ? hasPendingUpdates(doc) : isIncomplete(doc);
  }

  /** Gets changes that others in the room have made. The returned doc can still lack them when nobody responds. */
  function getSharedSheetLoader() {
    const loadSheet = getLatestSheetLoader();
    const diagramId = state.diagram.doc.meta?.diagramId;
    return async (sheetId: string): Promise<Y.Doc> => {
      const doc = await loadSheet(sheetId);
      if (!shouldSyncSheetWithRoom(diagramId, sheetId) && !lacksContentInRoom(sheetId, doc)) return doc;

      await syncSheetWithRoom(diagramId, sheetId, doc);
      doc.destroy();
      return loadSheet(sheetId);
    };
  }

  /** Others don't have changes that AI made before joining the room, unless their sheets are synced. */
  function syncAiChangesWithRoom() {
    const { diagram, sheet } = state;
    const loadSheet = getSharedSheetLoader();
    aiEditedSheetIds.forEach((sheetId) => {
      // The open sheet is always synced on joining.
      if (sheetId === getSheetId(sheet.doc)) return;
      if (!shouldSyncSheetWithRoom(diagram.doc.meta?.diagramId, sheetId)) return;
      loadSheet(sheetId).then(
        (doc) => doc.destroy(),
        (e) => console.error("Failed to sync sheet: ", sheetId, e),
      );
    });
  }

  function updateUnopenedSheetByAI(
    sheetId: string,
    update: Uint8Array,
    assertAllowed?: () => void,
  ): Promise<{ saved: boolean }> {
    const { diagram } = state;
    const { fileAccess } = storage;
    const merger = sheetUpdateMerger;
    const loadSheet = getLatestSheetLoader();
    const replacedMessage = "The sheet was replaced, so nothing was changed. Read it before trying again.";

    function assertAvailable() {
      assertAllowed?.();
      if (state.diagram !== diagram || storage.fileAccess !== fileAccess || !fileAccess.hasHandle()) {
        throw new Error("The user opened another diagram, so nothing was changed.");
      }
      // The sheet would be loaded from the previous storage and saved to the next one while a workspace is being opened.
      if (!state.ready || readableStorage !== storage || detachedDocs.has(diagram.doc)) {
        throw new Error("The app is still loading the diagram, so nothing was changed. Try again in a few seconds.");
      }
      if (!diagram.stores.sheetStore.getEntity(sheetId)) throw new Error(`Sheet not found: ${sheetId}`);
      if (getSheetId(state.sheet.doc) === sheetId || sheetRequest?.sheetId === sheetId) {
        throw new Error("The user opened this sheet, so nothing was changed. Try again in a few seconds.");
      }
    }

    return aiEditQueue.run(sheetId, async () => {
      assertAvailable();
      const loading = loadSheet(sheetId).catch((e) => {
        throw new Error("The app couldn't load this sheet from the storage, so nothing was changed.", { cause: e });
      });
      const latestDoc = await raceWithTimeout(loading, AI_LOAD_TIMEOUT);
      if (!latestDoc) {
        loading.then(
          (doc) => doc.destroy(),
          () => {},
        );
        throw new Error("The app couldn't load this sheet in time, so nothing was changed.");
      }
      let doc: Y.Doc;
      try {
        // Nothing can interrupt from here until the update is passed to the merger.
        assertAvailable();
        if (lacksContentInRoom(sheetId, latestDoc)) {
          throw new Error(
            "This sheet is empty, or its content isn't in this browser yet, so nothing was changed. In the latter case, it's synced when the user opens the sheet.",
          );
        }
        doc = aiUndoKeeper.restore(sheetId, latestDoc) ?? latestDoc;
        if (!isApplicable(doc, update)) throw new Error(replacedMessage);

        if (doc === latestDoc) {
          const sheet = newOpenSheet(doc);
          aiUndoKeeper.keep(sheetId, doc, newLocalMcpUndoManager(getScopes(sheet)));
          sheet.disposeStores();
        }
        Y.applyUpdate(doc, update, LOCAL_MCP_UPDATE_ORIGIN);
      } finally {
        if (!aiUndoKeeper.has(latestDoc)) latestDoc.destroy();
      }

      updatesDuringSave?.push({ sheetId, update });
      const result = await raceWithTimeout(merger.save(sheetId, update), AI_SAVE_TIMEOUT);
      if (result === "refused") {
        if (aiUndoKeeper.has(doc)) aiUndoKeeper.drop(sheetId);
        throw new Error(replacedMessage);
      }
      // Others who open the same workspace save it as well. Sending this after saving avoids doing it at the same time.
      postUnopenedSheetUpdate(diagram.doc.meta?.diagramId, sheetId, update);
      // This has to be kept even after the user opens the sheet, because the room can be joined later.
      if (state.diagram === diagram) aiEditedSheetIds.add(sheetId);
      // The user may have opened it or another diagram while it was being saved.
      if (state.diagram === diagram && getSheetId(state.sheet.doc) !== sheetId) {
        patchState({ aiChangedSheetIds: new Set(state.aiChangedSheetIds).add(sheetId) });
      }
      return { saved: result === "saved" };
    });
  }

  /** Returned function loads sheets from the current readable storage even after it's replaced. */
  function getIndependentSheetLoader() {
    const { fileAccess } = readableStorage;
    return async (sheetId: string): Promise<Y.Doc> => {
      const doc = createSheetDoc(sheetId);

      if (fileAccess.hasHandle()) {
        try {
          await fileAccess.openSheet(sheetId, doc);
          return doc;
        } catch (e) {
          // Never return the empty doc, because it can't be told from the sheet having no shapes.
          doc.destroy();
          throw e;
        }
      }

      const provider = newIndexeddbPersistence(sheetId, doc);
      await provider?.whenSynced;
      await provider?.destroy();
      return doc;
    };
  }

  /**
   * When the ID is specified, changes of other sheets that aren't open are left to be saved at intervals.
   */
  async function flush(unopenedSheetId?: string) {
    const [diagram, sheet, merger] = [diagramSaver, sheetSaver, sheetUpdateMerger];
    await diagram.flush();
    await sheet.flush();
    await merger.flush(unopenedSheetId);
    setProgress("savePending", "diagram", diagramSaver.isPending());
    setProgress("savePending", "sheet", sheetSaver.isPending());
    setProgress("saving", "diagram", false);
    setProgress("saving", "sheet", false);
  }

  /**
   * Set "blank" true when the sheet has just been created and doesn't belong to the current workspace.
   */
  async function initSheet(sheetId: string, blank = false) {
    const { workspaceType, fileAccess } = storage;
    const merger = sheetUpdateMerger;
    const request = { sheetId };
    sheetRequest = request;
    merger.hold(sheetId);
    const isLatest = () => sheetRequest === request;

    // Flush save throttles on new sheet opens
    await flush(sheetId);
    // Saves that already started aren't covered by the flush. The sheet to open can be one of their targets.
    // The current sheet should stay open until it's saved, otherwise its file would be read without the latest changes.
    await Promise.all([sheetSaveQueue.settle(sheetId), sheetSaveQueue.settle(getSheetId(state.sheet.doc))]);
    if (!isLatest()) return;

    let nextDoc = createSheetDoc(sheetId);
    let failed = false;

    if (!blank && fileAccess.hasHandle()) {
      patchState({ ready: false });
      try {
        await fileAccess.openSheet(sheetId, nextDoc);
        patchState({ syncStatus: "ok" });
        if (workspaceType) {
          await clearIndexeddbPersistence(sheetId);
        }
      } catch (e) {
        failed = true;
        handleSyncError(e);
        console.error("Failed to load local sheet: ", sheetId, e);
        // The file may have been applied halfway.
        nextDoc.destroy();
        nextDoc = createSheetDoc(sheetId);
      }
      patchState({ ready: true });
    }

    if (isLatest() && !blank && !failed) {
      const keptDoc = aiUndoKeeper.restore(sheetId, nextDoc, merger.get(sheetId));
      if (keptDoc) {
        nextDoc.destroy();
        nextDoc = keptDoc;
      }
    }

    const provider = newIndexeddbPersistence(sheetId, nextDoc);
    await provider?.whenSynced;
    if (!isLatest()) {
      await provider?.destroy();
      if (!aiUndoKeeper.has(nextDoc)) nextDoc.destroy();
      return;
    }

    // Let the user try to open it again.
    if (failed) {
      sheetRequest = undefined;
      merger.hold(undefined);
    }
    replace({ sheet: newOpenSheet(nextDoc, provider, failed) });
    // This has to be after binding the channel to the doc. Otherwise, the response could arrive before that and be lost.
    requestSheetSync(sheetId, Y.encodeStateAsUpdate(nextDoc));
  }

  /**
   * Unlike "initSheet", this does nothing when the sheet is already open or being opened.
   * Loading the open sheet again could discard changes made in the meantime.
   */
  async function openSheet(sheetId: string) {
    if (sheetRequest?.sheetId === sheetId) return;
    await initSheet(sheetId);
  }

  function retryOpenSheet() {
    return openSheet(getSheetId(state.sheet.doc));
  }

  async function cleanSheet() {
    const { fileAccess } = storage;
    const { sheet } = state;
    const saver = sheetSaver;
    const sheetId = getSheetId(sheet.doc);
    if (!sheetId || sheet.loadFailed) return;
    // The current doc already has these updates. They aren't compatible with the clean one.
    sheetUpdateMerger.remove(sheetId, sheetUpdateMerger.get(sheetId));

    const createNextSheet = () => {
      const ret = newOpenSheet(createSheetDoc(sheetId));
      ret.stores.layerStore.addEntities(sheet.stores.layerStore.getEntities());
      ret.stores.shapeStore.addEntities(sheet.stores.shapeStore.getEntities());
      Object.entries(sheet.stores.documentStore.getDocMap()).forEach(([id, doc]) => {
        ret.stores.documentStore.addDoc(id, doc);
      });
      return ret;
    };

    // The clean doc has all changes of the current one, and they must not be merged into each other.
    detachedDocs.add(sheet.doc);
    let nextSheet: OpenSheet | undefined;
    if (fileAccess.hasHandle()) {
      try {
        const saved = await sheetSaveQueue.run(sheetId, async () => {
          // The file can have changes made in other tabs. They would be lost because it's replaced as a whole.
          const savedDoc = new Y.Doc();
          try {
            if (!(await fileAccess.openSheet(sheetId, savedDoc))) return;
            applyUpdates(sheet.doc, [Y.encodeStateAsUpdate(savedDoc)], WORKSPACE_MERGE_ORIGIN);
          } finally {
            savedDoc.destroy();
          }
          nextSheet = createNextSheet();
          return fileAccess.overwriteSheetDoc(sheetId, nextSheet.doc, true);
        });
        if (!saved) throw new Error("The workspace isn't available.");
      } catch (e) {
        handleSyncError(e);
        console.error("Failed to save the clean sheet", e);
        // Keep the current doc, because the file still has its content.
        detachedDocs.delete(sheet.doc);
        saver.schedule();
        nextSheet?.dispose();
        return;
      }
    }

    nextSheet ??= createNextSheet();
    const nextDoc = nextSheet.doc;
    const provider = newIndexeddbPersistence(sheetId, nextDoc);
    if (provider) nextSheet.attach(provider);
    await provider?.whenSynced;

    // Another sheet may have been requested while saving the clean one.
    if (sheetRequest?.sheetId !== sheetId) {
      nextSheet.dispose();
      return;
    }

    replace({ sheet: nextSheet });
  }

  /**
   * Deletes the file of the sheet that has been deleted from the diagram. Assets stay because other sheets can use them.
   * When this throws an error, the file may remain.
   */
  async function deleteSheetFile(sheetId: string): Promise<void> {
    patchState({ deletingFileCount: state.deletingFileCount + 1 });
    try {
      await deleteSheetFileAfterSaving(sheetId);
    } finally {
      patchState({ deletingFileCount: state.deletingFileCount - 1 });
    }
  }

  async function deleteSheetFileAfterSaving(sheetId: string): Promise<void> {
    const target = storage;
    const { workspaceType, fileAccess } = target;
    const { diagram } = state;
    const saver = diagramSaver;
    const merger = sheetUpdateMerger;
    if (!workspaceType) return;
    if (diagram.stores.sheetStore.getEntity(sheetId)) throw new Error(`The sheet hasn't been deleted: ${sheetId}`);

    // The open sheet is saved when another one opens. That would create the file again.
    await waitUntil(() => storage !== target || getSheetId(state.sheet.doc) !== sheetId);

    // The sheet would open without its content if it remained in the diagram file.
    await saver.flush();
    await saver.settle();
    const savedDiagramDoc = new Y.Doc();
    try {
      if (!(await fileAccess.openDoc(DIAGRAM_FILE_NAME, savedDiagramDoc))) {
        throw new Error("The workspace isn't available.");
      }
      const savedSheetStore = newSheetStore({ ydoc: savedDiagramDoc });
      const savedSheets = savedSheetStore.getEntities();
      savedSheetStore.dispose();
      // It's blank when the file is missing.
      if (savedSheets.length === 0 || savedSheets.some((s) => s.id === sheetId))
        throw new Error("The diagram hasn't been saved.");
    } finally {
      savedDiagramDoc.destroy();
    }

    // Changes that couldn't be saved are passed to the merger after this.
    await sheetSaveQueue.settle(sheetId);
    if (state.diagram === diagram) {
      // The sheet would be loaded when joining the room, and that could create its file again.
      aiEditedSheetIds.delete(sheetId);
      aiUndoKeeper.drop(sheetId);
    }
    await sheetSaveQueue.run(sheetId, async () => {
      await fileAccess.deleteSheetFile(sheetId);
      merger.remove(sheetId, merger.get(sheetId));
    });
  }

  /** The condition is checked whenever the state changes. */
  function waitUntil(isSatisfied: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      if (isSatisfied()) return resolve();
      const unwatch = callback.bind(() => {
        if (!isSatisfied()) return;
        unwatch();
        resolve();
      });
    });
  }

  async function cleanCurrentSheet() {
    patchState({ cleaning: true });
    try {
      await cleanSheet();
    } finally {
      patchState({ cleaning: false });
    }
  }

  async function prepareDiagram(doc: Y.Doc): Promise<OpenDiagram> {
    const provider = newIndexeddbPersistence(INDEXEDDB_DIAGRAM_KEY, doc);
    await provider?.whenSynced;
    return newOpenDiagram(doc, provider);
  }

  async function initDiagram(diagramUpdate?: Uint8Array) {
    const { workspaceType } = storage;
    patchState({ ready: false });
    const doc = new Y.Doc();
    if (diagramUpdate) {
      Y.applyUpdate(doc, diagramUpdate);
    }

    const diagram = await prepareDiagram(doc);
    const { diagramStore, sheetStore } = diagram.stores;

    // Received one should stay as it is. Others would never get this change, and couldn't apply later ones depending on it.
    if (!diagramStore.getEntity().id && !diagramUpdate) {
      createInitialDiagram(diagramStore, generateUuid);
    }

    if (!doc.meta?.diagramId) {
      doc.meta ??= {};
      doc.meta.diagramId = diagramStore.getEntity().id;
    }

    if (sheetStore.getEntities().length === 0) {
      createInitialSheet(sheetStore, generateUuid);
    }

    sheetStore.selectSheet(getSheetIdFromQuery());
    // The received diagram doesn't belong to the current workspace.
    await initSheet(sheetStore.getSelectedSheet()!.id, !!workspaceType && !!diagramUpdate);

    replace({ diagram });
    patchState({ ready: true });
  }

  /**
   * The workspace has to be set by "setWorkspace" beforehand.
   * Returns false when the diagram doesn't open. The current one stays in that case.
   */
  async function openDiagramFromWorkspace(): Promise<boolean> {
    const { fileAccess } = storage;
    const {
      diagram: { doc: diagramDoc },
      sheet: { doc: sheetDoc, loadFailed },
    } = state;
    const savers = [diagramSaver, sheetSaver];

    await flush();
    patchState({ ready: false });
    // Updates from the room can still arrive, but current docs don't belong to the workspace to open.
    detachedDocs.add(diagramDoc).add(sheetDoc);
    const reattach = async () => {
      // This has to be while docs are detached. Otherwise, changes made during this would be saved to the workspace that couldn't be opened.
      await readableMerger.flush();
      // Pending saves would target the workspace that couldn't be opened.
      savers.forEach((saver) => saver.clear());
      detachedDocs.delete(diagramDoc);
      detachedDocs.delete(sheetDoc);
      // Sheets of the previous workspace aren't in memory.
      if (readableStorage.workspaceType) resetSyncedSheets();
      // Keep updates that arrived in the meantime, because the app goes back to having no workspace.
      await fileInMemoryAccess.overwriteDiagramDoc(diagramDoc);
      if (!loadFailed) await fileInMemoryAccess.overwriteSheetDoc(getSheetId(sheetDoc), sheetDoc);
    };
    const nextDoc = new Y.Doc();
    try {
      const result = await fileAccess.openDiagram(nextDoc);
      patchState({ syncStatus: "ok" });
      if (!result) {
        await reattach();
        patchState({ ready: true });
        return false;
      }
    } catch (e) {
      handleSyncError(e);
      console.error("Failed to open diagram", e);
      await reattach();
      patchState({ ready: true });
      return false;
    }

    closeWSClient();
    switchReadableStorage();
    await clearIndexeddbPersistenceAll();

    const diagram = await prepareDiagram(nextDoc);
    const { diagramStore, sheetStore } = diagram.stores;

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
          nextDoc,
          (doc) => fileAccess.openDoc(DIAGRAM_FILE_NAME, doc),
          (doc) => fileAccess.overwriteDiagramDoc(doc),
        );
        patchState({ syncStatus: "ok" });
      } catch (e) {
        handleSyncError(e);
        console.error("Failed to sync diagram", e);
      }
    }

    sheetStore.selectSheet(getSheetIdFromQuery());
    await initSheet(sheetStore.getSelectedSheet()!.id);

    replace({ diagram });
    patchState({ ready: true });
    return true;
  }

  async function clearDiagram() {
    const { fileAccess } = storage;
    await flush();
    closeWSClient();
    disconnectFileAccessGracefully(fileAccess);
    patchState({ ready: false });
    await clearIndexeddbPersistenceAll();

    const diagram = await prepareDiagram(new Y.Doc());
    const { diagramStore, sheetStore } = diagram.stores;

    if (!diagramStore.getEntity().id) {
      createInitialDiagram(diagramStore, generateUuid);
    }

    if (sheetStore.getEntities().length === 0) {
      createInitialSheet(sheetStore, generateUuid);
    }

    await initSheet(sheetStore.getSelectedSheet()!.id, true);

    replace({ diagram });
    patchState({ ready: true });
  }

  async function openRemoteDiagram(diagramUpdate?: Uint8Array) {
    const { workspaceType, fileAccess } = storage;
    const { diagram, sheet } = state;
    const savedBy = diagramSaver;
    if (
      workspaceType ||
      diagram.stores.sheetStore.getEntities().length > 1 ||
      sheet.stores.shapeStore.getEntities().length > 0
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
    patchState({ ready: false });
    await flush();
    // Saves that already started aren't covered by the flush. When they fail, their changes have to be kept before detaching.
    await savedBy.settle();
    await sheetSaveQueue.settle();
    await flush();
    detachedDocs.add(diagram.doc).add(sheet.doc);
    disconnectFileAccessGracefully(fileAccess);
    if (workspaceType) {
      // Close the current workspace. Otherwise, the remote diagram would be saved to its files.
      // The previous access may still have the content from before the workspace was opened.
      setWorkspace("", fileAccess, true);
    }
    await initDiagram(diagramUpdate);
  }

  /**
   * Sets where docs are loaded from and saved to from now on. Open docs stay as they are.
   * Members of the room keep getting files from the previous one until "openDiagramFromWorkspace" succeeds.
   * "fileAccess" is ignored when "workspaceType" is empty, because docs are kept in memory in that case.
   */
  function setWorkspace(workspaceType: string, fileAccess: FileAccess, resetMemory = false) {
    if (resetMemory) fileInMemoryAccess = newFileInMemoryAccess();
    const nextAccess = workspaceType ? fileAccess : fileInMemoryAccess;
    if (storage.workspaceType === workspaceType && storage.fileAccess === nextAccess) return;
    replace({ storage: { workspaceType, fileAccess: nextAccess } }, {}, !!workspaceType);
  }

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
   *
   * "commit" has to make everyone watching the state move to the new workspace before it returns.
   * Otherwise, they would look for assets of the merged content in the previous one.
   */
  async function saveToWorkspace(
    workspaceType: string,
    fileAccess: FileAccess,
    commit: (fn: () => void) => void = (fn) => fn(),
  ): Promise<boolean> {
    if (!(await fileAccess.openDirectory())) return false;

    const request = sheetRequest;
    const { diagram, sheet } = state;
    let merged: Awaited<ReturnType<typeof mergeIntoWorkspace>>;
    let updates: typeof updatesDuringSave;
    updatesDuringSave = [];
    try {
      await flush();
      await sheetSaveQueue.settle();
      merged = await mergeIntoWorkspace({ fileAccess, fileInMemoryAccess, diagram, sheet, saveQueue: sheetSaveQueue });
      // The merged docs are no longer open. The ones open now haven't been merged.
      if (sheetRequest !== request) throw new Error("Another sheet has opened");
    } finally {
      updates = updatesDuringSave;
      updatesDuringSave = undefined;
    }

    // The workspace has to be active before the docs change.
    // Merging the diagram can select another sheet, and it should be loaded from the workspace.
    fileInMemoryAccess = newFileInMemoryAccess();
    commit(() => replace({ storage: { workspaceType, fileAccess } }, { syncStatus: "ok" }));

    // Changes made while saving to the workspace may not be in its files yet.
    updates?.forEach(({ sheetId, update }) => sheetUpdateMerger.add(sheetId, update));
    sheetSaver.schedule();
    diagramSaver.schedule();

    // Errors of observers shouldn't interrupt this, otherwise docs that aren't merged would be saved to the workspace.
    if (merged.sheetUpdate) applyUpdates(sheet.doc, [merged.sheetUpdate], WORKSPACE_MERGE_ORIGIN);
    applyUpdates(diagram.doc, [merged.diagramUpdate], WORKSPACE_MERGE_ORIGIN);
    return true;
  }

  return {
    getState: () => state,
    watch: callback.bind,
    start,

    setWorkspace,
    openSheet,
    retryOpenSheet,
    cleanCurrentSheet,
    deleteSheetFile,
    initDiagram,
    openDiagramFromWorkspace,
    clearDiagram,
    saveToWorkspace,
    flush: () => flush(),
  };
}
export type WorkspaceSession = ReturnType<typeof newWorkspaceSession>;

function noop() {}

/** Returns undefined when it takes longer than the timeout. */
async function raceWithTimeout<T>(promise: Promise<T>, timeout: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeout);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** They are in the same Y.Doc. */
function getScopes(sheet: OpenSheet) {
  return Object.values(sheet.stores).map((s) => s.getScope());
}

function newUndoManagers(sheet: OpenSheet, aiUndoManager?: Y.UndoManager): UndoManagers {
  const scopes = getScopes(sheet);
  return {
    undoManager: new Y.UndoManager(scopes, { captureTimeout: 0 }),
    aiUndoManager: aiUndoManager ?? newLocalMcpUndoManager(scopes),
  };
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
