import { generateUuid } from "./utils/random";
import { AppCanvas } from "./components/appCanvas/AppCanvas";
import { AppToolbar } from "./components/appToolbar/AppToolbar";
import { AppFootbar } from "./components/AppFootbar";
import { createStyleScheme } from "./models/factories";
import { SheetList } from "./components/sheets/SheetList";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePersistence } from "./hooks/persistence";
import { getSheetURL } from "./utils/route";
import { AppHeader } from "./components/AppHeader";
import { AppCanvasProvider } from "./contexts/AppContextProvider";
import { AppRightPanel } from "./components/AppRightPanel";
import { EntranceDialog } from "./components/navigations/EntranceDialog";
import { newUserSettingStore } from "./stores/userSettingStore";
import { IAppCanvasContext } from "./contexts/AppCanvasContext";
import { isTouchDevice } from "./utils/devices";
import { GoogleDriveFolder } from "./google/types";
import { newDriveAccess } from "./google/composables/driveAccess";
import { FileAccess, getSheetFileName } from "./utils/fileAccess";
import { exportWorkspaceToAnother, newFileAccess } from "./composables/fileAccess";
import { AppUpdateNotice } from "./components/AppUpdateNotice";
import { SheetLoadError } from "./components/SheetLoadError";
import { LoadingDialog } from "./components/navigations/LoadingDialog";
import { WorkspacePickerDialog } from "./components/navigations/WorkspacePickerDialog";
import { useEffectOnce } from "./hooks/utils";
import { useHasMultipleSheet, useHasShape } from "./hooks/storeHooks";
import { newFeatureFlags } from "./composables/featureFlags";
import { useAppUpdate } from "./hooks/appUpdate";
import { useUnloadWarning } from "./hooks/window";
import { useToastMessages } from "./hooks/toastMessage";
import { ToastMessages } from "./components/ToastMessages";
import { useLocalStorageAdopter } from "./hooks/localStorage";
import "./i18n";
import { AiChangedSheetsContext } from "./contexts/AiChangedSheetsContext";
import { useAiChangedSheetNotice } from "./hooks/aiChangedSheets";
import { createAppUndoManager } from "./hooks/undoManager";
import { newThrottle } from "./utils/stateful/throttle";
import { useWebsocketClient } from "./hooks/realtimeHooks";
import { useTranslation } from "react-i18next";
import { useLocalMcpSheetRequests } from "./hooks/localMcpSheets";
import { useRemoteMcpHandler } from "./hooks/remoteMcp";

const USER_SETTING_KEY = "userSetting";

function App() {
  const { t } = useTranslation();
  const [fileAccess, setFileAccess] = useState<FileAccess>(() => newFileAccess());
  const { indexedDBMode } = newFeatureFlags();
  const websocketKind = useWebsocketClient()?.kind;

  const {
    workspaceType,
    setWorkspaceType,
    diagramStore,
    sheetStore,
    layerStore,
    shapeStore,
    documentStore,
    undoManager,
    aiUndoManager,
    aiChangedSheetIds,
    ready,
    savePending,
    mergePending,
    saving,
    deletingFile,
    openSheet,
    sheetLoadFailed,
    retryOpenSheet,
    cleanCurrentSheet,
    deleteSheetFile,
    initDiagram,
    openDiagramFromWorkspace,
    clearDiagram,
    saveToWorkspace,
    assetAPI,
    syncStatus,
    flushSaveThrottles,
  } = usePersistence({ generateUuid, fileAccess });

  useEffectOnce(() => {
    initDiagram();
  });

  useEffect(() => {
    return sheetStore.watchSelected(async () => {
      const sheet = sheetStore.getSelectedSheet();
      if (!ready || !sheet) return;

      await openSheet(sheet.id);
      history.replaceState(null, "", getSheetURL(sheet.id));
    });
  }, [openSheet, sheetStore, ready]);

  const userSetting = useMemo(() => {
    const userSettingStr = localStorage.getItem(USER_SETTING_KEY);
    const touchDevice = isTouchDevice();
    return newUserSettingStore({
      initialValue: userSettingStr
        ? JSON.parse(userSettingStr)
        : {
            leftDragAction: touchDevice ? "pan" : undefined,
            wheelAction: touchDevice ? "pan" : undefined,
            virtualKeyboard: touchDevice ? "modifiers" : undefined,
          },
    });
  }, []);
  useEffect(() => {
    const saveFn = newThrottle(
      () => {
        localStorage.setItem(USER_SETTING_KEY, JSON.stringify(userSetting.getState()));
      },
      100,
      true,
    );
    return userSetting.watch(saveFn);
  }, [userSetting]);

  const { toastMessages, closeToastMessage, pushToastMessage } = useToastMessages();
  useAiChangedSheetNotice({ aiChangedSheetIds, sheetStore, pushToastMessage });

  const acctx = useMemo<IAppCanvasContext>(() => {
    const context = {
      workspaceType,
      userSettingStore: userSetting,
      diagramStore,
      sheetStore,
      layerStore,
      shapeStore,
      documentStore,
      getStyleScheme: () => createStyleScheme(),
      undoManager: createAppUndoManager(undoManager),
      aiUndoManager: createAppUndoManager(aiUndoManager),
    };
    return context;
  }, [
    workspaceType,
    diagramStore,
    sheetStore,
    layerStore,
    shapeStore,
    documentStore,
    undoManager,
    aiUndoManager,
    userSetting,
  ]);

  const [workspaceActionType, setWorkspaceActionType] = useState<"open" | "save" | "export">();
  const [openDialog, setOpenDialog] = useState<undefined | "entrance" | "workspace">(
    !indexedDBMode ? "entrance" : undefined,
  );

  // Sheets shouldn't be switched while the workspace is being switched, and dialogs are open during that.
  useLocalMcpSheetRequests({ sheetStore, shapeStore, ready, loadFailed: sheetLoadFailed, blocked: !!openDialog });
  useRemoteMcpHandler({ blocked: !!openDialog });

  // Closing dialogs during this would detach the workspace while its diagram is still being loaded.
  const switchingWorkspaceRef = useRef(false);
  // Hides dialogs from the moment a folder is chosen. They show up again when it fails.
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false);

  const handleNoWorkspace = useCallback(() => {
    if (switchingWorkspaceRef.current) return;
    setOpenDialog(undefined);
    setWorkspaceType("");
  }, [setWorkspaceType]);

  const handleOpenWorkspace = useCallback(() => {
    setOpenDialog("workspace");
    setWorkspaceActionType("open");
  }, []);

  const handleSaveWorkspace = useCallback(() => {
    setOpenDialog("workspace");
    setWorkspaceActionType("save");
  }, []);

  const handleExportWorkspace = useCallback(() => {
    setOpenDialog("workspace");
    setWorkspaceActionType("export");
  }, []);

  const handleClearWorkspace = useCallback(async () => {
    await clearDiagram();
    setFileAccess(newFileAccess());
    setWorkspaceType("");
  }, [clearDiagram, setWorkspaceType]);

  const handleCleanSheet = useCallback(async () => {
    await cleanCurrentSheet();
  }, [cleanCurrentSheet]);

  const handleDeleteSheetFile = useCallback(
    async (sheetId: string) => {
      try {
        await deleteSheetFile(sheetId);
      } catch (e: any) {
        console.error("Failed to delete the sheet file", e);
        // Only owners can move files of Google Drive to the trash.
        const key = e?.status === 403 ? "delete_sheet.file_error_owner" : "delete_sheet.file_error";
        pushToastMessage({ text: t(key, { name: getSheetFileName(sheetId) }), type: "error" });
      }
    },
    [deleteSheetFile, pushToastMessage, t],
  );

  const savePendingFlag = useMemo(() => {
    return Object.values(savePending).some((v) => v);
  }, [savePending]);

  const savingFlag = useMemo(() => {
    return Object.values(saving).some((v) => v);
  }, [saving]);

  const [storedRightPanel, setRightPanel] = useLocalStorageAdopter({
    key: "right_panel",
    version: "1",
    initialValue: "",
    duration: 100,
  });
  // "AI" used to be "MCP".
  const rightPanel = storedRightPanel === "MCP" ? "AI" : storedRightPanel;
  const rightPanelWidth = 300;
  const canvasStyle = rightPanel ? { width: `calc(100% - ${rightPanelWidth}px)` } : { width: "" };
  const floatRightPanelStyle = rightPanel ? { transform: `translateX(${-rightPanelWidth}px)` } : {};
  const handleRightPanel = useCallback(
    (key: string) => {
      setRightPanel((v) => (v === key ? "" : key));
    },
    [setRightPanel],
  );

  const handleRealtimeClick = useCallback(() => {
    setRightPanel(websocketKind === "local-mcp" ? "AI" : "Realtime");
  }, [setRightPanel, websocketKind]);

  const closeDialog = useCallback(() => {
    if (switchingWorkspaceRef.current) return;
    setOpenDialog(undefined);
  }, []);

  const [exportAccess, setExportAccess] = useState<FileAccess>();
  const [exportProgress, setExportProgress] = useState<number>();

  const handleExportWorkspaceToAnother = useCallback(async () => {
    if (!exportAccess) return;

    setExportProgress(0);
    try {
      await exportWorkspaceToAnother(fileAccess, exportAccess, setExportProgress);
    } catch (e: any) {
      alert(`Failed to export: ${e.message}`);
    } finally {
      await exportAccess.disconnect();
      setExportAccess(undefined);
      setExportProgress(undefined);
    }
  }, [fileAccess, exportAccess]);

  // Unlike opening a workspace, the workspace isn't active until everything is saved there.
  const [savingWorkspaceType, setSavingWorkspaceType] = useState("");

  const handleFolderSelect = useCallback(async (): Promise<boolean> => {
    switch (workspaceActionType) {
      case "open": {
        const result = await openDiagramFromWorkspace();
        return result;
      }
      case "save":
        try {
          return await saveToWorkspace(savingWorkspaceType);
        } catch (e) {
          console.error("Failed to save to the workspace", e);
          pushToastMessage({ text: t("save_to_workspace_error"), type: "error" });
          return false;
        }
      case "export":
        await handleExportWorkspaceToAnother();
        return true;
      default:
        return false;
    }
  }, [
    workspaceActionType,
    openDiagramFromWorkspace,
    saveToWorkspace,
    savingWorkspaceType,
    handleExportWorkspaceToAnother,
    pushToastMessage,
    t,
  ]);

  const resetSelectFolderEffect = useEffectOnce(() => {
    (async () => {
      switchingWorkspaceRef.current = true;
      try {
        const result = await handleFolderSelect();
        if (result) {
          setOpenDialog(undefined);
        } else {
          setWorkspaceType("");
        }
      } catch (e) {
        console.error(e);
      } finally {
        switchingWorkspaceRef.current = false;
        setSwitchingWorkspace(false);
      }
    })();
  }, true);

  const handleLocalFolderSelect = useCallback(async () => {
    if (switchingWorkspaceRef.current) return;

    if (workspaceActionType === "export") {
      setExportAccess(newFileAccess());
    } else {
      const nextFileAccess = newFileAccess();
      setFileAccess(nextFileAccess);
      if (workspaceActionType === "save") {
        setSavingWorkspaceType("local");
      } else {
        setWorkspaceType("local", nextFileAccess);
      }
    }

    setSwitchingWorkspace(true);
    resetSelectFolderEffect();
  }, [resetSelectFolderEffect, workspaceActionType, setWorkspaceType]);

  const handleGoogleFolderSelect = useCallback(
    (folder: GoogleDriveFolder, token: string) => {
      if (switchingWorkspaceRef.current) return;

      if (workspaceActionType === "export") {
        setExportAccess(newDriveAccess({ folderId: folder.id, token }));
      } else {
        const nextFileAccess = newDriveAccess({ folderId: folder.id, token });
        setFileAccess(nextFileAccess);
        if (workspaceActionType === "save") {
          setSavingWorkspaceType("google");
        } else {
          setWorkspaceType("google", nextFileAccess);
        }
      }

      setSwitchingWorkspace(true);
      resetSelectFolderEffect();
    },
    [resetSelectFolderEffect, workspaceActionType, setWorkspaceType],
  );

  const handleOpenWorkspaceOnEntrance = useCallback(() => {
    setWorkspaceActionType("open");
    handleLocalFolderSelect();
  }, [handleLocalFolderSelect]);

  const handleGoogleFolderSelectOnEntrace = useCallback(
    (folder: GoogleDriveFolder, token: string) => {
      setWorkspaceActionType("open");
      handleGoogleFolderSelect(folder, token);
    },
    [handleGoogleFolderSelect],
  );

  const [revoking, setRevoking] = useState(false);
  const handleRevokeExternalConnections = useCallback(async () => {
    setRevoking(true);
    setOpenDialog(undefined);
    try {
      const res = await fetch(`${process.env.API_HOST}api/auth/revoke/`, { credentials: "include" });
      if (res.status !== 200) {
        const content = await res.json();
        throw new Error(content.error);
      }
    } catch (e: any) {
      alert(`Failed to revoke connections. ${e.message}`);
    } finally {
      setRevoking(false);
      setOpenDialog("entrance");
    }
  }, []);

  const hasShape = useHasShape(shapeStore);
  const hasMultipleSheet = useHasMultipleSheet(sheetStore);
  const hasTemporaryDiagram = !workspaceType && (hasShape || hasMultipleSheet);
  const saveProcessingFlag = !!workspaceType && (savePendingFlag || savingFlag || mergePending || deletingFile);
  const debug = useSyncExternalStore(userSetting.watch, () => userSetting.getState().debug);
  useUnloadWarning(!debug && (saveProcessingFlag || hasTemporaryDiagram));

  const appUpdate = useAppUpdate();

  const loading = !ready || switchingWorkspace || revoking || exportProgress !== undefined;

  // FIXME: Reduce screen blinking due to sheets transition. "bg-black" mitigates it a bit.
  return (
    <AppCanvasProvider
      acctx={acctx}
      assetAPI={assetAPI}
      toastMessages={toastMessages}
      showToastMessage={pushToastMessage}
    >
      <EntranceDialog
        open={openDialog === "entrance" && !switchingWorkspace}
        onNoWorkspaceClick={handleNoWorkspace}
        onOpenWorkspace={handleOpenWorkspaceOnEntrance}
        onGoogleFolderSelect={handleGoogleFolderSelectOnEntrace}
        onRevoke={handleRevokeExternalConnections}
        updateStatus={appUpdate.status}
        onUpdate={appUpdate.update}
      />
      <WorkspacePickerDialog
        open={openDialog === "workspace" && !switchingWorkspace}
        onClose={closeDialog}
        onLocalFolderSelect={handleLocalFolderSelect}
        onGoogleFolderSelect={handleGoogleFolderSelect}
        actionType={workspaceActionType}
        hasTemporaryDiagram={hasTemporaryDiagram}
      />
      <LoadingDialog open={loading} progress={exportProgress} />
      <div className="relative w-screen h-screen bg-gray-500 touch-none transition-all" style={canvasStyle}>
        <div className="w-full h-full" inert={sheetLoadFailed}>
          <AppCanvas sheetLoadFailed={sheetLoadFailed} />
          <div className="absolute right-7" style={{ top: "50%", transform: "translateY(-50%)" }}>
            <AppToolbar />
          </div>
          <div className="absolute bottom-2 right-4">
            <AppFootbar />
          </div>
        </div>
        {sheetLoadFailed ? (
          <div className="absolute inset-0">
            <SheetLoadError onRetry={retryOpenSheet} />
          </div>
        ) : undefined}
        {appUpdate.status !== "none" && appUpdate.status !== "dismissed" && !openDialog ? (
          // Keep the space of AI undo buttons between this and the footbar, and that of the toolbar on the right.
          <div className="absolute bottom-28 right-20">
            <AppUpdateNotice status={appUpdate.status} onUpdate={appUpdate.update} onClose={appUpdate.dismiss} />
          </div>
        ) : undefined}
      </div>
      <div
        className={"fixed top-0 bottom-0 left-full bg-white transition-transform"}
        style={{ width: rightPanelWidth, ...floatRightPanelStyle }}
      >
        <AppRightPanel selected={rightPanel} onSelect={handleRightPanel} sheetLoadFailed={sheetLoadFailed} />
      </div>
      <div className="fixed top-10 flex">
        <AiChangedSheetsContext value={aiChangedSheetIds}>
          <SheetList onDeleteSheetFile={handleDeleteSheetFile} />
        </AiChangedSheetsContext>
      </div>
      <div className="fixed left-0 top-0 flex">
        <AppHeader
          onClickOpen={handleOpenWorkspace}
          onClickSave={handleSaveWorkspace}
          onClickExport={handleExportWorkspace}
          onClickClear={handleClearWorkspace}
          onClickFlush={flushSaveThrottles}
          onClickCleanSheet={handleCleanSheet}
          savePending={savePendingFlag}
          mergePending={mergePending}
          saving={savingFlag}
          syncStatus={syncStatus}
          sheetLoadFailed={sheetLoadFailed}
          workspaceType={workspaceType as any}
          hasTemporaryDiagram={hasTemporaryDiagram}
          isWebsocketActive={!!websocketKind}
          onRealtimeClick={handleRealtimeClick}
        />
      </div>
      <ToastMessages messages={toastMessages} closeToastMessage={closeToastMessage} />
    </AppCanvasProvider>
  );
}

export default App;
