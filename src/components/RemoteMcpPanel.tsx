import { useCallback, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  disconnectAiClients,
  getRemoteMcpURL,
  isRemoteMcpEditable,
  remoteMcpClient,
  setRemoteMcpEditable,
  watchRemoteMcpEditable,
} from "../composables/realtime/remoteMcp";
import { GetAppStateContext } from "../contexts/AppContext";
import { useRemoteMcpStatus } from "../hooks/remoteMcp";
import { DisclosureField } from "./atoms/DisclosureField";
import { SwitchInput } from "./atoms/inputs/SwitchInput";

interface Props {
  badge?: React.ReactNode;
}

export const RemoteMcpPanel: React.FC<Props> = ({ badge }) => {
  const { t } = useTranslation();
  const getCtx = useContext(GetAppStateContext);
  const status = useRemoteMcpStatus();
  const [disconnecting, setDisconnecting] = useState(false);
  const [editable, setEditable] = useState(isRemoteMcpEditable);
  const handleEditableChange = useCallback((val: boolean) => {
    setRemoteMcpEditable(val);
    setEditable(val);
  }, []);
  useEffect(() => watchRemoteMcpEditable(() => setEditable(isRemoteMcpEditable())), []);
  const active = status === "on" || status === "connecting";
  // Keep the guide open after turning the access off. Otherwise, "Disconnect" would disappear right after it's pressed.
  const [guideOpen, setGuideOpen] = useState(active);
  if (active && !guideOpen) setGuideOpen(true);

  const handleDisconnect = useCallback(async () => {
    setDisconnecting(true);
    // Stop calls in progress without waiting for the relay.
    remoteMcpClient.turnOff();
    try {
      await disconnectAiClients();
      getCtx().showToastMessage({ type: "info", text: t("remote_mcp.disconnected") });
    } catch {
      getCtx().showToastMessage({ type: "error", text: t("remote_mcp.disconnect_failed") });
    } finally {
      setDisconnecting(false);
    }
  }, [getCtx, t]);

  const handleAccessChange = useCallback((val: boolean) => {
    if (val) {
      remoteMcpClient.turnOn();
    } else {
      remoteMcpClient.turnOff();
    }
  }, []);

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-bold">{t("remote_mcp.title")}</h3>
          {badge}
          <div className="ml-auto">
            <SwitchInput value={active} onChange={handleAccessChange} label={t("remote_mcp.title")} />
          </div>
        </div>
        <p role="status" className="font-semibold">
          {status === "off" ? "" : t(`remote_mcp.status.${status}`)}
        </p>
        {active ? undefined : <p>{t("remote_mcp.privacy_notice")}</p>}
        {!active && editable ? <p>{t("remote_mcp.editable_already")}</p> : undefined}
        <a
          href="/terms/privacy-policy/#ai-access"
          target="_blank"
          rel="noopener"
          className="self-start text-blue-500 underline"
        >
          {t("app.privacy_policy")}
        </a>
      </div>
      {active ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{t("remote_mcp.editable")}</span>
            <div className="ml-auto">
              <SwitchInput value={editable} onChange={handleEditableChange} label={t("remote_mcp.editable")} />
            </div>
          </div>
          <p>{t(editable ? "remote_mcp.editable_on" : "remote_mcp.editable_off")}</p>
        </div>
      ) : undefined}
      <DisclosureField label={t("remote_mcp.how_to_connect")} storageKey="ai-panel-connect" defaultOpen={guideOpen}>
        <p>{t(active ? "remote_mcp.setup" : "remote_mcp.setup_off")}</p>
        <CopyableAddress value={getRemoteMcpURL()} />
        <p>{t("remote_mcp.setup_local")}</p>
        <button
          type="button"
          className="self-start text-sm text-red-600 underline disabled:opacity-50"
          onClick={handleDisconnect}
          disabled={disconnecting}
        >
          {t("remote_mcp.disconnect")}
        </button>
        <p className="text-sm">{t("remote_mcp.disconnect_description")}</p>
      </DisclosureField>
    </>
  );
};

const CopyableAddress: React.FC<{ value: string }> = ({ value }) => {
  const { t } = useTranslation();
  const getCtx = useContext(GetAppStateContext);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      getCtx().showToastMessage({ type: "error", text: t("remote_mcp.copy_failed") });
    }
  }, [value, getCtx, t]);

  return (
    <div className="flex items-stretch gap-1">
      <span className="flex-1 p-1 border rounded-xs bg-white break-all select-all">{value}</span>
      <button type="button" className="px-2 border rounded-xs hover:bg-gray-200" onClick={handleCopy}>
        {t(copied ? "remote_mcp.copied" : "remote_mcp.copy")}
      </button>
    </div>
  );
};
