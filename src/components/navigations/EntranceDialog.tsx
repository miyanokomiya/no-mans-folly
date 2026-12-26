import { Dialog } from "../atoms/Dialog";
import { isFileAccessAvailable } from "../../utils/devices";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchGoogleAuthTokenOrRedirect } from "../../google/utils/auth";
import { useDrivePicker } from "../../google/hooks/drivePicker";
import { GoogleDriveFolder } from "../../google/types";
import googleDriveLogo from "../../assets/externals/google_drive_logo.png";
import folderColoredIcon from "../../assets/icons/folder_colored.svg";
import { usePageShowBackEffect } from "../../hooks/window";
import { useTranslation, Trans } from "react-i18next";
import { LangSelection } from "../molecules/LangSelection";
import { registerSW } from "virtual:pwa-register";

interface Props {
  open: boolean;
  onNoWorkspaceClick: () => void;
  onOpenWorkspace: () => void;
  onGoogleFolderSelect?: (folder: GoogleDriveFolder, token: string) => void;
  onRevoke?: () => void;
}

export const EntranceDialog: React.FC<Props> = ({
  open,
  onNoWorkspaceClick,
  onOpenWorkspace,
  onGoogleFolderSelect,
  onRevoke,
}) => {
  const { t } = useTranslation();
  const fileAccessAvailable = isFileAccessAvailable();

  const [googleToken, setGoogleToken] = useState<string>();
  const [googleMode, setGoogleMode] = useState<"" | "loading" | "ready" | "opening" | "opened">("");

  const handleGoogleFolderSelect = useCallback(
    (folder: GoogleDriveFolder) => {
      if (!googleToken) return;

      onGoogleFolderSelect?.(folder, googleToken);
      setGoogleMode("ready");
    },
    [onGoogleFolderSelect, googleToken],
  );
  const handleGoogleFolderClose = useCallback(() => {
    setGoogleMode("");
  }, []);

  const openGoogleDrivePicker = useDrivePicker({
    token: googleToken,
    onFolderPick: handleGoogleFolderSelect,
    onClose: handleGoogleFolderClose,
  });

  const handleGoogleClick = useCallback(() => {
    if (googleMode) return;

    setGoogleMode("loading");
    fetchGoogleAuthTokenOrRedirect()
      .then((token) => {
        setGoogleToken(token);
        setGoogleMode("opening");
      })
      .catch((e) => {
        console.error(e);
        setGoogleMode("");
      });
  }, [googleMode]);

  usePageShowBackEffect(
    useCallback(() => {
      setGoogleMode("");
    }, []),
  );

  useEffect(() => {
    if (!googleToken || googleMode !== "opening") return;

    setGoogleMode("opened");
    openGoogleDrivePicker();
  }, [googleToken, googleMode, openGoogleDrivePicker]);

  const [updateAvailable, setUpdateAvailable] = useState(false);
  const updateSWRef = useRef<(reloadPage?: boolean) => void>(undefined);
  useEffect(() => {
    updateSWRef.current = registerSW({
      onNeedRefresh() {
        setUpdateAvailable(true);
      },
      onRegisteredSW(_, registration) {
        // Browsers put off this check for a while after the page loads, so request it right away.
        // Pages without a controller, such as the first visit, can't be reloaded by the update.
        if (navigator.serviceWorker.controller) registration?.update().catch(() => {});
      },
    });
  }, []);
  const handleClickUpdate = useCallback(() => {
    if (updateAvailable) {
      updateSWRef.current?.(true);
    }
  }, [updateAvailable]);

  if (googleMode === "opened") {
    return <></>;
  }

  const loading = !!googleMode;

  const buttonStyle = "w-60 py-2 px-4 rounded-xs flex items-center justify-center hover:opacity-70";

  return (
    <Dialog open={open} title={t("open_workspace")} onClose={onNoWorkspaceClick}>
      <div className="w-96">
        {updateAvailable ? (
          <div className="mb-4 p-2 bg-green-100 border-2 rounded-xs">
            <p>
              <Trans i18nKey="update_sw" />
            </p>
            <div className="mt-2 flex justify-center">
              <button
                type="button"
                className="w-40 py-1 px-2 rounded-xs flex items-center justify-center bg-white border border-gray-500 font-semibold"
                onClick={handleClickUpdate}
                disabled={loading}
              >
                {t("reload")}
              </button>
            </div>
          </div>
        ) : undefined}
        <p>{t("select_workspace")}</p>
        <div className="mt-4 flex flex-col items-center">
          {fileAccessAvailable ? (
            <button
              type="button"
              className={buttonStyle + " bg-blue-400 text-white gap-2"}
              onClick={onOpenWorkspace}
              disabled={loading}
            >
              <img src={folderColoredIcon} alt="" className="w-8 h-8 bg-white rounded-xs" />
              <span className="w-full text-center text-lg">{t("local_folder")}</span>
            </button>
          ) : (
            <p className="text-red-500 font-bold text-center">{t("local_folder.unsupported")}</p>
          )}
        </div>
        <div className="mt-4 flex flex-col items-center">
          <button
            type="button"
            className={buttonStyle + " bg-blue-400 text-white gap-2"}
            onClick={handleGoogleClick}
            disabled={loading}
          >
            <img src={googleDriveLogo} alt="" className="w-8 h-8 bg-white rounded-xs" />
            <span className="w-full text-center text-lg">{t(googleMode ? "loading" : "google_drive")}</span>
          </button>
          <a href="/terms/privacy-policy/" target="_blank" className="mt-2 text-blue-500 underline font-semibold">
            {t("app.privacy_policy")}
          </a>
        </div>
        <p className="mt-4">{t("noworkspace.warning")}</p>
        <div className="mt-4 flex flex-col items-center">
          <button
            type="button"
            className={buttonStyle + " border border-gray-500 font-semibold gap-2"}
            onClick={onNoWorkspaceClick}
            disabled={loading}
          >
            {t("noworkspace.start")}
          </button>
        </div>
        <p className="mt-4"> {t("exconnection.revoke.description")}</p>
        <p>({t("exconnection.revoke.visibility")})</p>
        <div className="mt-4 flex flex-col items-center">
          <button
            type="button"
            className={buttonStyle + " border border-red-400 text-red-500 font-semibold gap-2"}
            onClick={onRevoke}
            disabled={loading}
          >
            {t("exconnection.revoke")}
          </button>
        </div>
        <div className="mt-2 flex flex-col items-center justify-center">
          <a href={process.env.DOC_PATH!} target="_blank" className="mt-2 text-blue-500 underline font-semibold">
            {t("app.documentation")}
          </a>
          <LangSelection />
        </div>
      </div>
    </Dialog>
  );
};
