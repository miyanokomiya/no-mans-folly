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
import { FormButton } from "./atoms/buttons/FormButton";
import { InlineField } from "./atoms/InlineField";
import { ToggleInput } from "./atoms/inputs/ToggleInput";

export const RemoteMcpPanel: React.FC = () => {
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

  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-lg font-bold">{t("remote_mcp.title")}</h3>
      <InlineField label="Status">
        <span>{t(`remote_mcp.status.${status}`)}</span>
      </InlineField>
      <p>
        {t("remote_mcp.privacy_notice")}{" "}
        <a
          href="/terms/privacy-policy/#ai-access"
          target="_blank"
          rel="noopener"
          className="text-blue-500 underline font-semibold"
        >
          {t("app.privacy_policy")}
        </a>
      </p>
      {active ? (
        <FormButton variant="delete" onClick={remoteMcpClient.turnOff}>
          {t("remote_mcp.turn_off")}
        </FormButton>
      ) : (
        <FormButton variant="submit" onClick={remoteMcpClient.turnOn}>
          {t("remote_mcp.turn_on")}
        </FormButton>
      )}
      <p>{t("remote_mcp.description")}</p>
      <p>{t("remote_mcp.setup")}</p>
      <p className="p-1 border rounded-xs bg-white break-all select-all">{getRemoteMcpURL()}</p>
      <InlineField label={t("remote_mcp.editable")}>
        <ToggleInput value={editable} onChange={handleEditableChange} />
      </InlineField>
      <p>{t("remote_mcp.editable_description")}</p>
      <FormButton variant="delete" onClick={handleDisconnect} disabled={disconnecting}>
        {t("remote_mcp.disconnect")}
      </FormButton>
      <p>{t("remote_mcp.disconnect_description")}</p>
    </div>
  );
};
