import { useCallback, useEffect, useMemo, useState } from "react";
import { PopupButton } from "./atoms/PopupButton";
import { Dialog, DialogButtonAlert, DialogButtonPlain } from "./atoms/Dialog";
import { isCtrlOrMeta } from "../utils/devices";
import { OutsideObserver } from "./atoms/OutsideObserver";
import { useGlobalKeydownEffect } from "../hooks/window";
import { GOOGLE_AUTH_RETIEVAL_URL } from "../google/utils/auth";
import { CleanSheetDialog } from "./navigations/CleanSheetDialog";
import { ListButton, ListSpacer } from "./atoms/buttons/ListButton";
import { useUserSetting } from "../hooks/storeHooks";
import { useTranslation } from "react-i18next";

interface Props {
  onClickOpen: () => void;
  onClickSave: () => void;
  onClickExport: () => void;
  onClickClear: () => void;
  onClickFlush: () => void;
  onClickCleanSheet: () => void;
  savePending: boolean;
  /** Set true when changes of sheets that aren't open haven't been saved. */
  mergePending: boolean;
  saving: boolean;
  syncStatus: "ok" | "autherror" | "unknownerror";
  sheetLoadFailed?: boolean;
  workspaceType?: "" | "local" | "google";
  hasTemporaryDiagram?: boolean;
  isWebsocketActive?: boolean;
  onRealtimeClick?: () => void;
}

export const AppHeader: React.FC<Props> = ({
  onClickOpen,
  onClickSave,
  onClickExport,
  onClickClear,
  onClickFlush,
  onClickCleanSheet,
  savePending,
  mergePending,
  saving,
  syncStatus,
  sheetLoadFailed,
  workspaceType,
  hasTemporaryDiagram,
  isWebsocketActive,
  onRealtimeClick,
}) => {
  // Used for pretending to save
  const [ctrlS, setCtrlS] = useState(false);
  const [popupedKey, setPopupedKey] = useState("");
  const [userSetting] = useUserSetting();
  const { t } = useTranslation();

  const onClickPopupButton = useCallback(
    (name: string) => {
      if (popupedKey === name) {
        setPopupedKey("");
      } else {
        setPopupedKey(name);
      }
    },
    [popupedKey],
  );

  const closePopup = useCallback(() => {
    setPopupedKey("");
  }, []);
  const storageMessage = useMemo(() => {
    const baseClass = "rounded-xs h-7 px-2 flex items-center text-white select-none ";

    if (!workspaceType) {
      return (
        <button className={baseClass + "bg-red-500"} type="button" onClick={() => onClickPopupButton("file")}>
          No workspace
        </button>
      );
    }

    if (syncStatus === "unknownerror") {
      return <span className={baseClass + "bg-red-500"}>Failed to sync</span>;
    }

    if (workspaceType === "google" && syncStatus === "autherror") {
      return (
        <a className={baseClass + "bg-orange-500"} href={GOOGLE_AUTH_RETIEVAL_URL} target="_blank" rel="noreferrer">
          Auth expired. Click here to open sign in page. Data will be synced after auth recovered.
        </a>
      );
    }

    if (saving || ctrlS) {
      return <span className={baseClass + "bg-yellow-500"}>Saving...</span>;
    }

    if (savePending || mergePending) {
      return (
        <button type="button" className={baseClass + "bg-yellow-500"} onClick={onClickFlush}>
          Pending...
        </button>
      );
    }

    return <span className={baseClass + "bg-lime-500"}>Synched</span>;
  }, [onClickPopupButton, savePending, mergePending, saving, ctrlS, syncStatus, workspaceType, onClickFlush]);

  const handleClickOpen = useCallback(() => {
    setPopupedKey("");
    onClickOpen();
  }, [onClickOpen]);

  const handleClickSave = useCallback(() => {
    setPopupedKey("");
    onClickSave();
  }, [onClickSave]);

  const handleClickExport = useCallback(() => {
    setPopupedKey("");
    onClickExport();
  }, [onClickExport]);

  const [openClearConfirm, setOpenClearConfirm] = useState(false);
  const closeClearConfirm = useCallback(() => {
    setOpenClearConfirm(false);
  }, []);

  const handleClickClear = useCallback(() => {
    setPopupedKey("");
    setOpenClearConfirm(true);
  }, []);

  const [openCleanConfirm, setOpenCleanConfirm] = useState(false);
  const closeCleanConfirm = useCallback(() => {
    setOpenCleanConfirm(false);
  }, []);

  const handleClickCleanSheet = useCallback(() => {
    setPopupedKey("");
    setOpenCleanConfirm(true);
  }, []);

  const handleProcCleanSheet = useCallback(() => {
    setOpenCleanConfirm(false);
    onClickCleanSheet();
  }, [onClickCleanSheet]);

  const clearDiagram = useCallback(() => {
    setOpenClearConfirm(false);
    onClickClear();
  }, [onClickClear]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "s" && isCtrlOrMeta(e)) {
        e.preventDefault();

        if (savePending || mergePending) {
          onClickFlush?.();
        } else if (syncStatus === "ok") {
          setCtrlS(true);
        } else {
          onClickPopupButton("file");
        }
      }
    },
    [onClickPopupButton, onClickFlush, savePending, mergePending, syncStatus],
  );
  useGlobalKeydownEffect(handleKeyDown);

  useEffect(() => {
    if (!ctrlS) return;

    const timer = setTimeout(() => {
      setCtrlS(false);
    }, 3000);
    return () => clearTimeout(timer);
  }, [ctrlS]);

  // Saving is retried while it fails. That shouldn't prevent the user from leaving the workspace.
  const isWorkspaceStable = !saving && (!savePending || syncStatus !== "ok");

  const fileItems = useMemo(() => {
    if (workspaceType) {
      return (
        <div className="flex flex-col w-max">
          <ListButton disabled={!isWorkspaceStable} onClick={handleClickExport}>
            {t("header.export_workspace")}
          </ListButton>
          <ListButton disabled={!isWorkspaceStable} onClick={handleClickClear}>
            {t("header.disconnect_workspace")}
          </ListButton>
          <ListSpacer />
          <ListButton disabled={!isWorkspaceStable || sheetLoadFailed} onClick={handleClickCleanSheet}>
            {t("header.clean_sheet")}
          </ListButton>
        </div>
      );
    }

    return (
      <div className="flex flex-col w-max">
        <ListButton onClick={handleClickOpen}>{t("header.open_workspace")}</ListButton>
        <ListButton onClick={handleClickSave}>{t("header.save_and_open_workspace")}</ListButton>
        {hasTemporaryDiagram ? (
          <>
            <ListSpacer />
            <ListButton onClick={handleClickClear}>{t("header.clear_workspace")}</ListButton>
          </>
        ) : undefined}
      </div>
    );
  }, [
    t,
    handleClickOpen,
    handleClickSave,
    handleClickExport,
    handleClickClear,
    handleClickCleanSheet,
    workspaceType,
    hasTemporaryDiagram,
    isWorkspaceStable,
    sheetLoadFailed,
  ]);

  return userSetting.displayMode === "no-hud" ? undefined : (
    <OutsideObserver className="h-10 px-1 bg-white rounded-b flex items-center" onClick={closePopup}>
      <PopupButton
        name="file"
        opened={popupedKey === "file"}
        popup={fileItems}
        onClick={onClickPopupButton}
        popupPosition="right"
      >
        <div className="px-2">{t("header.file")}</div>
      </PopupButton>
      <div className="ml-2 text-sm">{storageMessage}</div>
      <div className="ml-1 flex items-center justify-center">
        <button
          type="button"
          className={"rounded-full w-6 h-6 border-1 " + (isWebsocketActive ? "bg-green-500" : "bg-gray-300")}
          onClick={onRealtimeClick}
        ></button>
      </div>
      <Dialog
        open={openClearConfirm}
        onClose={closeClearConfirm}
        title={workspaceType ? t("header.disconnect_workspace") : t("header.clear_workspace")}
        actions={
          <>
            <DialogButtonPlain onClick={closeClearConfirm}>{t("cancel")}</DialogButtonPlain>
            <DialogButtonAlert onClick={clearDiagram}>{t("clear")}</DialogButtonAlert>
          </>
        }
      >
        {workspaceType ? (
          <div>
            <p>This action closes this diagram.</p>
            <p>Workspace files will not be affected by this action.</p>
          </div>
        ) : (
          <div>
            <p>This diagram is yet to be saved to any workspace.</p>
            <p>This action will clear this diagram and it cannot be undone.</p>
          </div>
        )}
      </Dialog>
      <CleanSheetDialog open={openCleanConfirm} onClickOK={handleProcCleanSheet} onClose={closeCleanConfirm} />
    </OutsideObserver>
  );
};
